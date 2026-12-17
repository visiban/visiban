import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #3127 — the one-time "Moved here" notes. Geometry (attached under the trigger, right-aligned on a phone) needs a
// real browser. Set MOVED_HERE_SHOTS_DIR to also write the MR's side-by-side screenshots there, light and dark.
const SHOTS = process.env.MOVED_HERE_SHOTS_DIR
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}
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
      await shot(page, `board-actions-${theme}-1440`)
      await page.keyboard.press('Escape')
      await expect(note).toHaveCount(0)
      const view = page.getByTestId('moved-here-view')
      await expect(view).toBeVisible()
      await shot(page, `view-${theme}-1440`)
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
      await shot(page, `board-actions-${theme}-390`)
    })
  })
}

// The notes stay inside the viewport at every width, whatever the trigger's position (#3127).
async function expectInside(page: Page, testId: string, width: number) {
  const note = page.getByTestId(testId)
  await expect(note).toBeVisible({ timeout: 10_000 })
  const b = (await note.boundingBox())!
  expect(b.x).toBeGreaterThanOrEqual(0)
  expect(b.x + b.width).toBeLessThanOrEqual(width)
}

for (const width of [320, 390, 640, 768]) {
  test.describe(`View note at ${width}`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 768 })
    test('stays inside the viewport', async ({ page }) => {
      await open(page, 'light')
      await page.getByTestId('moved-here-board-actions').getByRole('button', { name: 'Got it' }).click()
      await expectInside(page, 'moved-here-view', width)
      if (width === 390) await shot(page, 'view-light-390')
    })
    if (width === 390) {
      test('stays inside the viewport (dark)', async ({ page }) => {
        await open(page, 'dark')
        await page.getByTestId('moved-here-board-actions').getByRole('button', { name: 'Got it' }).click()
        await expectInside(page, 'moved-here-view', width)
        await shot(page, 'view-dark-390')
      })
    }
  })
}

test.describe('Board actions note at 320', () => {
  test.use({ viewport: { width: 320, height: 844 }, hasTouch: true })
  test('stays inside the viewport', async ({ page }) => {
    await open(page, 'light')
    await expectInside(page, 'moved-here-board-actions', 320)
  })
})
