import type { Page, Locator } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { BOARD_FULL, BOARD_LIST_ITEM } from './fixtures/board'
import { routeAuth, routeBoard } from './helpers'

// #3043: dialogs, the palette, the board header, breadcrumbs and drawer rows have a 44px hit area
// whenever the pointer is coarse, at any width; a fine pointer keeps the desktop sizes. The New
// group dialog is deliberately not covered here (the Groups redesign owns it).

const BOARDS = [{ ...BOARD_LIST_ITEM, id: 1, uid: 'board00001x', name: 'Platform operations board 1', current_user_role: 'admin' }]

const list = (results: unknown[]) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify({ count: results.length, next: null, previous: null, results }),
})

async function routeHome(page: Page, boards: unknown[] = BOARDS) {
  await routeAuth(page)
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) => route.fulfill(list(boards)))
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (route) => route.fulfill(list([])))
  await page.route(/\/api\/v1\/board-templates\/?(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
}

const box = async (locator: Locator) => (await locator.boundingBox())!

/** Soft-assert each named control is at least 44x44 (or exactly the fine-pointer size). */
async function expectHitAreas(controls: Record<string, Locator>, min: number | null, fine?: Record<string, [number, number]>) {
  for (const [name, control] of Object.entries(controls)) {
    await expect(control, name).toBeVisible()
    const b = await box(control)
    if (min !== null) {
      expect.soft(b.width, `${name} width`).toBeGreaterThanOrEqual(min)
      expect.soft(b.height, `${name} height`).toBeGreaterThanOrEqual(min)
    } else if (fine?.[name]) {
      expect.soft([Math.round(b.width), Math.round(b.height)], `${name} size`).toEqual(fine[name])
    }
  }
}

const dialogControls = (page: Page) => {
  const dialog = page.getByRole('dialog')
  return {
    close: dialog.getByRole('button', { name: 'Close' }),
    cancel: dialog.getByRole('button', { name: 'Cancel' }),
  }
}

async function openNewBoard(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'New board', exact: true }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

for (const [width, height] of [[768, 1024], [390, 844], [320, 700]] as const) {
  test.describe(`touch targets at ${width}px`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true })

    test('New board dialog controls are 44px', async ({ page }) => {
      await routeHome(page)
      await openNewBoard(page)
      const dialog = page.getByRole('dialog')
      await expectHitAreas({
        ...dialogControls(page),
        name: dialog.getByRole('textbox').first(),
        defaultCheckbox: dialog.locator('label:has(input[type=checkbox])'),
        create: dialog.getByRole('button', { name: 'Create Board' }),
      }, 44)
    })

    test('Delete board dialog buttons are 44px', async ({ page }) => {
      await routeHome(page)
      await page.goto('/')
      await page.getByRole('button', { name: /^More actions for/ }).first().tap()
      await page.getByRole('menuitem', { name: 'Delete' }).tap()
      const dialog = page.getByRole('dialog', { name: 'Delete board?' })
      await expectHitAreas({
        ...dialogControls(page),
        cancel: dialog.getByRole('button', { name: 'Cancel' }),
        delete: dialog.getByRole('button', { name: /^Delete/ }),
      }, 44)
    })

    test('Join group dialog buttons are 44px', async ({ page }) => {
      await routeHome(page, [])
      await page.goto('/')
      await page.getByRole('button', { name: 'I have an invite link' }).click()
      const dialog = page.getByRole('dialog')
      await expectHitAreas({
        cancel: dialog.getByRole('button', { name: 'Cancel' }),
        join: dialog.getByRole('button', { name: 'Join', exact: true }),
        token: dialog.getByRole('textbox'),
      }, 44)
    })

    test('the board header, breadcrumbs, palette and drawer are 44px', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, { ...BOARD_FULL, group: 7, group_name: 'Platform' } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const banner = page.getByRole('banner')
      await expect(banner.getByRole('button', { name: /switch board$/ })).toBeVisible({ timeout: 10_000 })
      const header: Record<string, Locator> = {
        rename: banner.getByRole('button', { name: 'Rename board' }),
        star: banner.getByRole('button', { name: /^(Star|Unstar) board/ }),
        health: banner.getByRole('button', { name: /^Health status/ }),
        boardName: banner.getByRole('button', { name: /switch board$/ }),
      }
      // Phones show only the last crumb, and Home is reached from the drawer.
      if (width >= 640) header.home = banner.getByRole('link', { name: 'Home' })
      await expectHitAreas(header, 44)

      // The switcher's option rows (BoardSwitcher) take the same lift.
      await header.boardName.click()
      await expectHitAreas({ switcherOption: page.getByRole('option').first() }, 44)
      await page.keyboard.press('Escape')

      await page.evaluate(() => window.dispatchEvent(new CustomEvent('visiban:open-palette')))
      const palette = page.getByRole('dialog', { name: /./ }).last()
      await expect(page.getByRole('listbox', { name: 'Results' })).toBeVisible()
      await expectHitAreas({
        search: palette.getByRole('combobox'),
        row: page.getByRole('listbox', { name: 'Results' }).getByRole('option').first(),
      }, 44)
      await page.keyboard.press('Escape')

      await banner.getByRole('button', { name: 'Open navigation' }).tap()
      const rows = page.getByRole('dialog', { name: /navigation/i }).getByRole('link')
      const n = await rows.count()
      expect(n).toBeGreaterThan(0)
      await expectHitAreas({ closeDrawer: page.getByRole('button', { name: 'Close navigation' }) }, 44)
      for (let i = 0; i < n; i++) {
        expect.soft((await box(rows.nth(i))).height, `drawer row ${i}`).toBeGreaterThanOrEqual(44)
      }
    })
  })
}

for (const width of [640, 767]) {
  test.describe(`board header at ${width}px`, () => {
  test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true })
  test(`the board header controls are 44px at ${width}px with a coarse pointer`, async ({ page }) => {
    await routeAuth(page)
    // A group-bearing board, so the breadcrumb has a Home link to measure.
    await routeBoard(page, { ...BOARD_FULL, group: 7, group_name: 'Platform' } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const banner = page.getByRole('banner')
    await expect(banner.getByRole('button', { name: /switch board$/ })).toBeVisible({ timeout: 10_000 })
    await expectHitAreas({
      home: banner.getByRole('link', { name: 'Home' }),
      rename: banner.getByRole('button', { name: 'Rename board' }),
      star: banner.getByRole('button', { name: /^(Star|Unstar) board/ }),
      health: banner.getByRole('button', { name: /^Health status/ }),
      boardName: banner.getByRole('button', { name: /switch board$/ }),
    }, 44)
  })
  })
}

test.describe('fine pointer at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('keeps the desktop sizes', async ({ page }) => {
    await routeHome(page)
    await openNewBoard(page)
    const dialog = page.getByRole('dialog')
    await expectHitAreas({
      close: dialog.getByRole('button', { name: 'Close' }),
      create: dialog.getByRole('button', { name: 'Create Board' }),
    }, null, { close: [28, 28], create: [127, 36] })
    expect((await box(dialog.getByRole('textbox').first())).height).toBe(34)
  })
})
