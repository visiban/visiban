import type { Page, Locator } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD, SWIMLANE } from './fixtures/board'
import { routeAuth, routeBoard } from './helpers'

// #3043: dialogs, the palette, the board header, breadcrumbs and drawer rows have a 44px hit area
// whenever the pointer is coarse, at any width; a fine pointer keeps the desktop sizes.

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
async function expectHitAreas(controls: Record<string, Locator>, min: number | null, fine?: Record<string, [number | null, number]>) {
  for (const [name, control] of Object.entries(controls)) {
    await expect(control, name).toBeVisible()
    const b = await box(control)
    if (min !== null) {
      expect.soft(b.width, `${name} width`).toBeGreaterThanOrEqual(min)
      expect.soft(b.height, `${name} height`).toBeGreaterThanOrEqual(min)
    } else if (fine?.[name]) {
      // A null width means a text button: its width follows the font (127px locally, 120px on the CI
      // runner), so only the height is the desktop-size contract.
      const [w, h] = fine[name]
      if (w !== null) expect.soft(Math.round(b.width), `${name} width`).toBe(w)
      expect.soft(Math.round(b.height), `${name} height`).toBe(h)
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

for (const [width, height] of [[1024, 768], [768, 1024], [390, 844], [320, 700]] as const) {
  test.describe(`touch targets at ${width}px`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true })

    test('New board dialog controls are 44px', async ({ page }) => {
      await routeHome(page)
      await openNewBoard(page)
      const dialog = page.getByRole('dialog')
      await expectHitAreas({
        ...dialogControls(page),
        name: dialog.getByRole('textbox').first(),
        exampleCardsCheckbox: dialog.locator('label:has(#add-example-cards)'),
        defaultCheckbox: dialog.locator('label:has(#set-default-board)'),
        create: dialog.getByRole('button', { name: 'Create Board' }),
      }, 44)
    })

    test('New group dialog controls are 44px', async ({ page }) => {
      await routeHome(page)
      // With no groups yet, the 1024px Groups card offers "Create a group"; below it the heading has "New group" (#3024).
      await page.goto('/')
      await page.getByRole('button', { name: /^(New group|Create a group)$/ }).first().tap()
      const dialog = page.getByRole('dialog', { name: 'New group' })
      await expectHitAreas({
        ...dialogControls(page),
        name: dialog.getByRole('textbox', { name: 'Name' }),
        description: dialog.getByRole('textbox', { name: /^Description/ }),
        topLevel: dialog.getByRole('button', { name: /^Top level/ }),
        create: dialog.getByRole('button', { name: 'Create group' }),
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
        star: banner.getByRole('button', { name: /^(Star|Unstar) board/ }),
        health: banner.getByRole('button', { name: /^Health status/ }),
        boardName: banner.getByRole('button', { name: /switch board$/ }),
      }
      // Below 900px a board header shows only the last crumb (#3122); Boards is reached from the drawer.
      if (width >= 900) header.boards = banner.getByRole('link', { name: 'Boards' })
      // #3122: Live, Activity and Board actions are in the header row from 640px, after the tabs on a phone. A
      // healthy Live dot is not drawn on a phone (it shows only when degraded), so it is measured from 640px.
      if (width >= 640) header.live = banner.getByRole('button', { name: /^Live, / })
      header.activity = page.getByRole('button', { name: 'Activity', exact: true })
      header.boardActions = page.getByRole('button', { name: 'Board actions', exact: true })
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
    // A group-bearing board, so the header carries its full crumb trail.
    await routeBoard(page, { ...BOARD_FULL, group: 7, group_name: 'Platform' } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const banner = page.getByRole('banner')
    await expect(banner.getByRole('button', { name: /switch board$/ })).toBeVisible({ timeout: 10_000 })
    await expectHitAreas({
      // The "Boards /" crumb is hidden below 900px (#3122), so it has no hit area to measure here.
      star: banner.getByRole('button', { name: /^(Star|Unstar) board/ }),
      health: banner.getByRole('button', { name: /^Health status/ }),
      boardName: banner.getByRole('button', { name: /switch board$/ }),
      live: banner.getByRole('button', { name: /^Live, / }),
      activity: banner.getByRole('button', { name: 'Activity', exact: true }),
      boardActions: banner.getByRole('button', { name: 'Board actions', exact: true }),
    }, 44)
  })
  })
}

// #3122: the toolbar row's own controls on a touch tablet, with the tabs shown and then folded into Board ▾.
test.describe('toolbar row at 1024px with a coarse pointer', () => {
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true })

  test('tabs, Filters, View and the Board menu are 44px', async ({ page }) => {
    const lanes = Array.from({ length: 12 }, (_, i) => ({ ...SWIMLANE, id: i + 1, uid: `lane${String(i + 1).padStart(6, '0')}x`, name: `Lane ${i + 1}`, position: i }))
    const cards = lanes.map((lane, i) => ({ ...CARD, id: 1000 + i, uid: `c${String(i).padStart(10, '0')}`, title: `Card ${i + 1}`, swimlane: lane.id }))
    await routeAuth(page)
    await routeBoard(page, { ...BOARD_FULL, swimlanes: lanes, cards } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText('Card 1', { exact: true }).first()).toBeVisible({ timeout: 10_000 })
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    const nav = page.getByRole('navigation', { name: 'Board toolbar' })
    await expectHitAreas({
      boardTab: nav.getByRole('button', { name: 'Board', exact: true }),
      summaryTab: nav.getByRole('button', { name: 'Summary', exact: true }),
      filters: nav.locator('[data-filters-trigger]'),
      view: nav.getByRole('button', { name: 'View', exact: true }),
    }, 44)

    const scroll = (await page.locator('[data-board-scroll]').boundingBox())!
    await page.mouse.move(scroll.x + scroll.width / 2, scroll.y + scroll.height / 2)
    await page.mouse.wheel(0, 600)
    await expectHitAreas({ boardMenu: nav.getByRole('button', { name: 'Board menu' }) }, 44)
  })
})

// Every visible header control's box in one in-page read. Reading them one call at a time let the header move
// between two reads while it was still settling, which showed up as a different "overlap" on each run.
const headerBoxes = (banner: Locator) => banner.locator('a:visible, button:visible').evaluateAll((els) =>
  els.map((el) => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return { name: el.getAttribute('aria-label') ?? (el as HTMLElement).innerText.trim(), b: { x, y, width, height } }
  }))

// #3122: from 640px a long board name keeps at least 12 characters, without pushing the header out of line.
for (const width of [768, 900]) {
  test.describe(`long board name at ${width}px with a coarse pointer`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true })

    test(`the name keeps 12 characters and the header does not overflow at ${width}px`, async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, {
        ...BOARD_FULL,
        name: 'Sales Pipeline Q4 Roadmap Enterprise Accounts',
        group: 7,
        group_name: 'Platform Engineering and Customer Operations',
      } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const banner = page.getByRole('banner')
      const name = banner.getByRole('button', { name: /switch board$/ })
      await expect(name).toBeVisible({ timeout: 10_000 })
      // The text box itself, against 12 "0" widths in its own font.
      const { shown, floor } = await name.locator('span').first().evaluate((el) => {
        const probe = document.createElement('span')
        probe.style.cssText = 'display:inline-block;width:12ch'
        el.parentElement!.appendChild(probe)
        const floor = probe.getBoundingClientRect().width
        probe.remove()
        return { shown: el.getBoundingClientRect().width, floor }
      })
      expect(shown).toBeGreaterThanOrEqual(floor - 0.5)
      expect(await banner.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      const boxes = (await headerBoxes(banner)).map((c) => c.b)
      boxes.sort((a, b) => a.x - b.x)
      for (let i = 1; i < boxes.length; i++) {
        expect.soft(boxes[i].x, `header control ${i} overlaps the one before it`).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 0.5)
      }
      expect(boxes[boxes.length - 1].x + boxes[boxes.length - 1].width).toBeLessThanOrEqual(width)
    })
  })
}

test.describe('breadcrumb trail at 640px with a coarse pointer', () => {
  test.use({ viewport: { width: 640, height: 900 }, hasTouch: true, isMobile: true })

  test('a long group and board name never overlap the Home crumb or other header controls', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, {
      ...BOARD_FULL,
      name: 'Sales Pipeline Q4 Roadmap Enterprise Accounts',
      group: 7,
      group_name: 'Platform Engineering and Customer Operations',
    } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const banner = page.getByRole('banner')
    await expect(banner.getByRole('button', { name: /switch board$/ })).toBeVisible({ timeout: 10_000 })
    const boxes = (await headerBoxes(banner)).filter((c) => c.b.width > 0)
    expect(boxes.length).toBeGreaterThan(4)
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].b
        const c = boxes[j].b
        const overlapX = Math.min(a.x + a.width, c.x + c.width) - Math.max(a.x, c.x)
        const overlapY = Math.min(a.y + a.height, c.y + c.height) - Math.max(a.y, c.y)
        expect.soft(overlapX > 0.5 && overlapY > 0.5, `${boxes[i].name} overlaps ${boxes[j].name}`).toBe(false)
      }
    }
  })
})

test.describe('fine pointer at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } })


  test('keeps the desktop sizes on the board header, switcher, palette and drawer', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, { ...BOARD_FULL, group: 7, group_name: 'Platform' } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const banner = page.getByRole('banner')
    await expect(banner.getByRole('button', { name: /switch board$/ })).toBeVisible({ timeout: 10_000 })
    // Exact to 0.5px. Text-sized widths (star, health, board name, Home) vary with the font, so
    // those are pinned by height only.
    const expectSize = async (name: string, locator: Locator, width: number | null, height: number) => {
      await expect(locator, name).toBeVisible()
      const b = await box(locator)
      if (width !== null) expect.soft(Math.abs(b.width - width), `${name} width ${b.width}`).toBeLessThanOrEqual(0.5)
      expect.soft(Math.abs(b.height - height), `${name} height ${b.height}`).toBeLessThanOrEqual(0.5)
    }
    await expectSize('star', banner.getByRole('button', { name: /^(Star|Unstar) board/ }), null, 20)
    await expectSize('health', banner.getByRole('button', { name: /^Health status/ }), null, 24)
    await expectSize('boardName', banner.getByRole('button', { name: /switch board$/ }), null, 36)
    await expectSize('boards crumb', banner.getByRole('link', { name: 'Boards' }), null, 20)
    await expectSize('menu', banner.getByRole('button', { name: 'Open navigation' }), 62, 36)

    await banner.getByRole('button', { name: /switch board$/ }).click()
    await expectSize('switcher option', page.getByRole('option').first(), 350, 36)
    await page.keyboard.press('Escape')

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('visiban:open-palette')))
    await expect(page.getByRole('listbox', { name: 'Results' })).toBeVisible()
    await expectSize('palette search', page.getByRole('dialog', { name: /./ }).last().getByRole('combobox'), null, 20)
    await expectSize('palette row', page.getByRole('listbox', { name: 'Results' }).getByRole('option').first(), 478, 34)
    await page.keyboard.press('Escape')

    await banner.getByRole('button', { name: 'Open navigation' }).click()
    await expectSize('drawer row', page.getByRole('dialog', { name: /navigation/i }).getByRole('link').first(), 283, 36)
    await expectSize('close drawer', page.getByRole('button', { name: 'Close navigation' }), 36, 36)
  })

  test('keeps the desktop sizes', async ({ page }) => {
    await routeHome(page)
    await openNewBoard(page)
    const dialog = page.getByRole('dialog')
    await expectHitAreas({
      close: dialog.getByRole('button', { name: 'Close' }),
      create: dialog.getByRole('button', { name: 'Create Board' }),
    }, null, { close: [28, 28], create: [null, 36] })
    expect((await box(dialog.getByRole('textbox').first())).height).toBe(34)
  })
})

// #3264: the inline pencil (rename, edit) and drag-grip buttons on lane bands and settings rows have a 44px hit area
// whenever the pointer is coarse. The lane band and the board-name pencil exist only above the phone breakpoint.
const fieldDef = (id: number, name: string) => ({
  id, uid: `cfuid0000${id}`, name, field_type: 'text', choices: [], position: 0,
  show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'band',
  number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
})

for (const [width, height] of [[768, 1024], [390, 844], [320, 700]] as const) {
  test.describe(`pencil and grip buttons at ${width}px with a coarse pointer (#3264)`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true })

    test('lane band grip, board-name pencil and the card and lane field rows are 44px', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, {
        ...BOARD_FULL,
        custom_field_definitions: [fieldDef(3264, 'Customer')],
        swimlane_custom_field_definitions: [fieldDef(3265, 'Owner')],
      } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
      // The board-name pencil only shows inside the Rename board editor's idle state, which the header no longer
      // reaches (#3122); its class is pinned in vitest instead.
      if (width > 640) await expectHitAreas({ laneGrip: page.getByRole('button', { name: `Reorder ${SWIMLANE.name}` }) }, 44)

      await page.goto(`/boards/${BOARD_FULL.id}?settings=rules`)
      const settings = page.getByRole('dialog', { name: 'Board settings' })
      await expect(settings).toBeVisible({ timeout: 10_000 })
      // Phones pick the section from the SelectDropdown sheet; wider screens from the sidebar tabs.
      const openSection = async (label: string) => {
        if (width <= 640) {
          await settings.getByRole('combobox', { name: /Section/ }).click()
          await page.getByRole('listbox', { name: 'Section' }).getByRole('option', { name: label, exact: true }).click()
        }
        else await settings.getByRole('tab', { name: new RegExp(`^${label.split(' (')[0]}`) }).click()
      }
      await openSection('Card fields (1)')
      const fieldRow = {
        grip: page.getByRole('button', { name: 'Drag to reorder Customer' }),
        edit: page.getByRole('button', { name: 'Edit Customer' }),
        remove: page.getByRole('button', { name: 'Delete Customer' }),
      }
      await expect(fieldRow.edit).toBeVisible()
      await expectHitAreas(fieldRow, 44)

      await openSection('Swimlane fields (1)')
      const laneRow = {
        grip: page.getByRole('button', { name: 'Drag to reorder Owner' }),
        edit: page.getByRole('button', { name: 'Edit Owner' }),
        remove: page.getByRole('button', { name: 'Delete Owner' }),
      }
      await expect(laneRow.edit).toBeVisible()
      await expectHitAreas(laneRow, 44)
    })
  })
}

// #3264: the card description pencil and the group rename and description pencils grew from 36px or less to 44px at
// widths above the phone breakpoint, where only `max-sm:` used to apply. Opened at 768px with a coarse pointer, so a
// revert of the `[@media(pointer:coarse)]` classes fails here.
test.describe('inline pencils above the phone breakpoint with a coarse pointer (#3264)', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true })

  test('the card description pencil is 44px', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.getByText(CARD.title).first().tap()
    const panel = page.getByRole('dialog').first()
    await expectHitAreas({ descriptionPencil: panel.getByRole('button', { name: 'Edit description' }) }, 44)
  })

  test('the group rename and description pencils are 44px', async ({ page }) => {
    const owner = BOARD_LIST_ITEM.owner
    const group = {
      id: 3264, name: 'Platform', parent: null, parent_name: null, owner, description: 'Shared platform work.', member_preview: [owner],
      member_count: 8, board_count: 0, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true,
      health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null,
      health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
      shared_labels: [], allowed_priorities: [], default_board_member_role: 'member', created_at: '2026-01-01T00:00:00Z',
      current_user_role: 'admin', current_user_role_source: null,
    }
    await routeAuth(page)
    await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
    // The group page's own sub-resources (boards, members, labels, history) answer empty; the group itself answers by id.
    await page.route(/\/api\/v1\/groups\/3264\/.*/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
    await page.route(/\/api\/v1\/groups\/3264\/?(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(group) }))
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill(list([group])))
    await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(list([])))
    await page.goto(`/groups/${group.id}`)
    const detail = page.locator('main')
    await expectHitAreas({
      renamePencil: detail.getByRole('button', { name: 'Rename group' }),
      descriptionPencil: detail.getByRole('button', { name: 'Edit description' }),
    }, 44)
  })
})
