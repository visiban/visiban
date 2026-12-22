import type { Request } from '@playwright/test'
import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #3202 — Preview as… a member: board menu → picker → banner → Exit preview. jsdom has no
// layout, so the banner's wrapping, its 44px Exit button and the picker sheet are measured
// here at 390, 320 and 768 (mobile is near first class) and at a desktop width.

const sam = { id: 41, username: 'sam', display_name: 'Sam Kim', avatar_url: '' }
const MEMBERS = [
  { id: 1, user: { id: 1, username: 'admin', display_name: 'Ada Admin', avatar_url: '' }, role: 'admin' },
  { id: 2, user: sam, role: 'member' },
  { id: 3, user: { id: 42, username: 'vic', display_name: 'Vic Viewer', avatar_url: '' }, role: 'viewer' },
]
const DESCRIPTOR = {
  subject: sam, subject_kind: 'member', effective_role: 'member', can_move_others: false, can_assign: false,
  show_column_rules: true, deciding_layer: 'own_switch', advanced_open: null,
}

async function openBoard(page: Page) {
  await routeAuth(page)
  const board = { ...BOARD_FULL, members: MEMBERS, current_user_role: 'admin' }
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(board) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/preview/`, async (route) => {
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({ subject: sam.id })
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(DESCRIPTOR) })
  })
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
}

for (const [width, height] of [[390, 844], [320, 640], [768, 1024], [1280, 800]] as const) {
  test(`preview a member from the board menu and exit, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openBoard(page)
    const actions = page.getByRole('button', { name: 'Board actions', exact: true }).first()
    await expect(actions).toBeVisible({ timeout: 10_000 })
    // The admin's own header: an editable health status trigger and a live star (checked again in the preview).
    const healthTrigger = page.getByRole('button', { name: /^Health status/ })
    await expect(healthTrigger.first()).toBeVisible()
    await actions.click()
    await page.getByRole('menuitem', { name: 'Preview as a member…' }).click()

    const dialog = page.getByRole('dialog', { name: 'Preview as a member' })
    await expect(dialog).toBeVisible()
    const rows = dialog.getByRole('list', { name: 'Who to preview' }).getByRole('button')
    // The default first, then members and viewers; admins are not offered.
    await expect(rows).toHaveText([/A member with default settings/, /Sam Kim/, /Vic Viewer/])
    for (const row of await rows.all()) {
      expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    await rows.nth(1).click()

    const banner = page.getByTestId('board-preview-banner')
    await expect(banner).toBeVisible()
    await expect(banner).toContainText(
      "Previewing as Sam Kim. Column rules: shown, from Sam's own switch. Their own filters, links to other boards, stars and notifications are not shown. Nothing you change on this board is saved; your own view settings still are.",
    )
    const box = (await banner.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    const exit = banner.getByRole('button', { name: 'Exit preview' })
    const exitBox = (await exit.boundingBox())!
    if (width < 640) expect(exitBox.height).toBeGreaterThanOrEqual(44)
    expect(exitBox.x + exitBox.width).toBeLessThanOrEqual(width)

    // Read-only: no write leaves the browser while previewing, from any surface below.
    const writes: string[] = []
    const onRequest = (r: Request) => {
      if (r.url().includes('/api/') && r.method() !== 'GET' && !r.url().includes('/preview/')) writes.push(`${r.method()} ${r.url()}`)
    }
    page.on('request', onRequest)
    // The card menu offers no enabled write: move, assign, priority, block, archive, delete.
    // At 320x640 the banner leaves the card below the fold. The card menu closes on a scroll outside it,
    // and a scroll event lands a frame after the scroll: left to Playwright's own scroll-into-view, it
    // lands after the right-click and closes the menu it just opened. Scroll first and let it settle.
    const firstCard = page.locator('[data-card-id]').first()
    await firstCard.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await firstCard.click({ button: 'right' })
    const menu = page.getByRole('menu', { name: /^Card actions:/ })
    await expect(menu).toBeVisible()
    const writeItems = menu.getByRole('menuitem', { name: /Move|Assign|Priority|Block|Archive|Delete/ })
    expect(await writeItems.count()).toBeGreaterThan(0)
    for (const item of await writeItems.all()) await expect(item).toHaveAttribute('aria-disabled', 'true')
    await menu.getByRole('menuitem', { name: 'Archive card' }).click({ force: true })
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    // The board header is drawn by the page, outside the board view, and is off as well: the star is
    // refused with the reason, and health status is the reader's plain pill, not the admin's trigger.
    const star = page.getByRole('button', { name: 'Star board. Nothing on this board is saved while you preview it.' })
    await expect(star).toHaveAttribute('aria-disabled', 'true')
    await star.click({ force: true })
    await expect(healthTrigger).toHaveCount(0)

    // The admin-only menu entries are gone while previewing.
    await actions.click()
    await expect(page.getByRole('menuitem', { name: 'Board settings' })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Preview as a member…' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    expect(writes).toEqual([])
    page.off('request', onRequest)

    await exit.click()
    await expect(banner).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Star board', exact: true })).not.toHaveAttribute('aria-disabled', 'true')
    await expect(healthTrigger.first()).toBeVisible()
    await actions.click()
    await expect(page.getByRole('menuitem', { name: 'Board settings' })).toBeVisible()
  })
}
