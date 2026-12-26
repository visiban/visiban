import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// #3234 (quiet defaults, #3174): a collaborator or a viewer never sees the admin-only column chrome, on a desktop or a
// phone: no stale threshold pill, no bare entry-requirement marker (one with unmet cards does show: every role), and no
// column-rules lock text. A board admin on the same board sees the pill and the bare marker, which proves the locators.
const AMOUNT = {
  id: 501, uid: 'fld0000501a', name: 'Amount', field_type: 'number', position: 0, field_set: null,
  choices: [], is_required: false,
}
const rule = (uid: string) => ({ uid, field_uid: AMOUNT.uid, field_set_uid: null, operator: 'gt', operand: '50000', position: 0 })
// First, so the phone shows it: its own stale threshold, and an entry rule every card in it meets (a bare rule).
const QUIET = {
  ...COLUMN_TODO, id: 1, name: 'Quiet', position: 0, staleness_source: 'column', effective_staleness_threshold_days: 14,
  entry_enforcement: 'block', entry_requirements: [rule('req000000001')],
}
// A rule a card fails: its marker shows to every role.
const UNMET_COL = {
  ...COLUMN_TODO, id: 3, uid: 'col0000003r', name: 'Review', position: 1, entry_enforcement: 'block',
  entry_requirements: [rule('req000000002')],
}
const MET = { ...CARD, id: 13, uid: 'card00013mt', title: 'Met deal', column: QUIET.id, position: 0, custom_field_values: [{ id: 1, field_definition: AMOUNT.id, value: '90000' }] }
const UNMET = { ...CARD, id: 12, uid: 'card00012un', title: 'Unmet deal', column: UNMET_COL.id, position: 0 }
const board = (role: string) => ({
  ...BOARD_FULL, current_user_role: role, always_show_column_rules: false,
  columns: [QUIET, UNMET_COL], swimlanes: [SWIMLANE], cards: [MET, UNMET], custom_field_definitions: [AMOUNT], custom_field_sets: [],
})

async function open(page: Page, role: string) {
  await routeAuth(page)
  await routeBoard(page, board(role) as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(MET.title).first()).toBeVisible({ timeout: 20_000 })
}

// The lock lives only inside Board settings, which only a board admin can open (Ctrl+, is admin-only). So the
// non-admin check is: the shortcut opens nothing and no lock is on the page. The admin control opens it.
async function expectNoLockText(page: Page) {
  await page.keyboard.press('Control+,')
  await expect(page.getByRole('dialog', { name: 'Board settings' })).toHaveCount(0)
  await expect(page.getByTestId('board-column-rules-lock')).toHaveCount(0)
  await expect(page.getByText('Always show column rules on this board')).toHaveCount(0)
}

for (const [label, viewport] of [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
  test.describe(`column rules by role at ${label} (#3234)`, () => {
    test.use({ viewport, hasTouch: label === '390' })

    for (const role of ['collaborator', 'viewer'] as const) {
      test(`a ${role} sees no threshold pill, no bare entry marker and no lock text`, async ({ page }) => {
        await open(page, role)
        await expect(page.getByTestId('column-stale-pill')).toHaveCount(0)
        if (label === '1440') {
          // Exactly one marker: Review's, which has an unmet card; Quiet's bare rule stays quiet.
          await expect(page.getByTestId('column-entry-line')).toHaveCount(1)
          await expect(page.getByTestId('column-entry-unmet')).toHaveText('1')
        }
        // The phone header draws no entry marker for any role (an admin sees 0 too), so there is nothing to
        // assert there; what is phone-visible is the threshold pill, asserted above (and drawn for an admin below).
        await expectNoLockText(page)
      })
    }

    test('a board admin sees the pill and the bare marker (the control)', async ({ page }) => {
      await open(page, 'admin')
      await expect(page.getByTestId('column-stale-pill').first()).toBeVisible()
      if (label === '1440') await expect(page.getByTestId('column-entry-line')).toHaveCount(2)
      // The lock is there for them, as a control: Board settings opens, and the checkbox is on the page.
      await page.keyboard.press('Control+,')
      const dialog = page.getByRole('dialog', { name: 'Board settings' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('searchbox', { name: 'Find a setting' }).fill('Always show column rules')
      await dialog.getByRole('option').first().click()
      await expect(dialog.getByRole('checkbox', { name: 'Always show column rules on this board' })).toBeVisible()
    })
  })
}

test.describe('a member on a phone turns column rules on from the board menu (#3233)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('Board actions › Show column rules brings the threshold pill back', async ({ page }) => {
    await open(page, 'member')
    await expect(page.getByTestId('column-stale-pill')).toHaveCount(0)
    await page.getByRole('button', { name: /Board actions/ }).click()
    const item = page.getByRole('menuitemcheckbox', { name: 'Show column rules' })
    await expect(item).toHaveAttribute('aria-checked', 'false')
    // First item in the phone menu (#3233), not only present.
    await expect(page.getByRole('menuitemcheckbox').or(page.getByRole('menuitem')).first()).toHaveAccessibleName('Show column rules')
    await item.click()
    await expect(page.getByTestId('column-stale-pill').first()).toBeVisible()
    // And off again (#3534): the pills go, so the toggle gives visible feedback both ways.
    await page.getByRole('button', { name: /Board actions/ }).click()
    await expect(item).toHaveAttribute('aria-checked', 'true')
    await item.click()
    await expect(page.getByTestId('column-stale-pill')).toHaveCount(0)
  })

  // #3534: the item only changes the Board tab's column headers, so Summary and Analytics do not offer it.
  test('Board actions lists Show column rules on the Board tab and not on Summary (#3534)', async ({ page }) => {
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/`, (route) => route.fulfill({ json: { swimlanes: [], extension_panels: [] } }))
    await open(page, 'member')
    await page.getByRole('button', { name: /Board actions/ }).click()
    const items = page.getByRole('menuitemcheckbox', { name: 'Show column rules' })
    await expect(items).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByTestId('board-toolbar').getByRole('button', { name: /Summary/ }).click()
    await expect(page).toHaveURL(/view=summary/)
    await page.getByRole('button', { name: /Board actions/ }).click()
    await expect(page.getByRole('menuitem').first()).toBeVisible()
    await expect(items).toHaveCount(0)
  })
})
