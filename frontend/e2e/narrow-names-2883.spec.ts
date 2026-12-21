import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard, openToolbarAction } from './helpers'
import { BOARD_FULL, CARD, BOARD_USER } from './fixtures/board'

// #2883 — a long unbroken name beside content-sized siblings must keep a readable width on a phone, not
// stack one character per line. MEASURES the comment author and the Board settings card field and field set names at 320px
// and 390px: before the fix they measured under 30px (mostly 0px).
const LONG = 'Extraordinarilylongunbrokennamethatkeepsgoingonandon'
const field = (id: number, name: string) => ({
  id, uid: `cfuid00000${id}`, name, field_type: 'text', choices: [], position: id, show_on_card: true, show_on_row: false,
  is_admin_only: false, is_required: false, help_text: '', band_visibility: 'hidden', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
})
const board = {
  ...BOARD_FULL,
  custom_field_definitions: [field(1, LONG), field(2, 'Budget owner')],
  custom_field_sets: [{ id: 1, uid: 'fsuid000001', name: `Set ${LONG}`, description: null, position: 0, default_size: 'summary', scope: 'all', swimlanes: [], field_ids: [1], created_at: '2026-01-01T00:00:00Z' }],
}
const comment = {
  id: 5, body: 'ok', author: { ...BOARD_USER, username: LONG, display_name: LONG },
  created_at: '2026-01-01T00:00:00Z', edited_at: '2026-01-02T00:00:00Z', imported_from_username: '',
}

async function setup(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await routeAuth(page)
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/**`, (route) => {
    const url = route.request().url()
    const body = url.endsWith(`/cards/${CARD.id}/`) ? CARD
      : url.includes('/comments/') ? [comment]
        : url.includes('/timeline/') ? { count: 0, next: null, previous: null, results: [] }
          : url.includes('/extensions/') ? { sections: [] } : []
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 15_000 })
}

// 8ch at the smallest text size here is over 50px; a name squeezed by its siblings measures under 20px.
const expectReadable = async (name: Locator) => {
  await expect.poll(async () => (await name.boundingBox())?.width ?? 0).toBeGreaterThan(50)
}

for (const width of [320, 390]) {
  test(`comment author name keeps its width at ${width}px (#2883)`, async ({ page }) => {
    await setup(page, width)
    await page.getByText(CARD.title).first().click()
    await page.getByRole('dialog').getByRole('tab', { name: /Comments|Activity/ }).first().click()
    const row = page.locator('[data-comment-id="5"]')
    await expect(row).toBeVisible()
    await expectReadable(row.locator(`span[title="${LONG}"]`))
  })

  test(`Board settings card field names keep their width at ${width}px (#2883)`, async ({ page }) => {
    await setup(page, width)
    await openToolbarAction(page, 'Settings')
    const dialog = page.getByRole('dialog', { name: 'Board settings' })
    const select = dialog.getByLabel('Section')
    const pick = async (section: RegExp) => select.selectOption((await select.locator('option').filter({ hasText: section }).getAttribute('value'))!)
    await pick(/^Card fields/)
    await expectReadable(dialog.locator(`span[title="${LONG}"]`).first())
    // Expanding the field set shows its member list: the name sits beside the move and Remove buttons.
    await pick(/^Field sets/)
    await dialog.locator(`button[aria-expanded][title^="Set ${LONG}"]`).click()
    await expectReadable(dialog.getByRole('listitem').locator(`span[title="${LONG}"]`).filter({ hasText: 'Text' }).last())
  })
}
