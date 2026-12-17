import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #1847 / #1309 — set "date before" in the Filter panel's operator editor, add a text filter on a second
// field, then switch the join to Or and see which cards show. Vitest covers the matching rules; this pins
// the real-browser wiring (operator menu, join switch, URL).
const launch = { id: 920, uid: 'cfuid0000920', name: 'Launch', field_type: 'date', choices: [], position: 0, show_on_card: false, is_required: false, help_text: '', choice_colors: {}, created_at: '2026-01-01T00:00:00Z' }
const owner = { id: 921, uid: 'cfuid0000921', name: 'Owner', field_type: 'text', choices: [], position: 1, show_on_card: false, is_required: false, help_text: '', choice_colors: {}, created_at: '2026-01-01T00:00:00Z' }

const mk = (id: number, title: string, values: { field_definition: number; value: string }[]) => ({
  ...CARD, id, uid: `opcard${String(id).padStart(6, '0')}`, title, position: id, custom_field_values: values,
})
const EARLY = mk(801, 'Early launch', [{ field_definition: launch.id, value: '2026-10-01' }])
const LATE_BOB = mk(802, 'Late Bob', [{ field_definition: launch.id, value: '2027-02-01' }, { field_definition: owner.id, value: 'Bob' }])
const LATE_ANN = mk(803, 'Late Ann', [{ field_definition: launch.id, value: '2027-02-01' }, { field_definition: owner.id, value: 'Ann' }])

test.describe('custom field filter operators and match any (#1847, #1309)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('date before, then Or across two fields', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, { ...BOARD_FULL, cards: [EARLY, LATE_BOB, LATE_ANN], custom_field_definitions: [launch, owner] } as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText('Early launch', { exact: true })).toBeVisible({ timeout: 10_000 })

    await page.getByRole('button', { name: /^Filters/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    // #3176 — custom fields sit behind the Advanced disclosure.
    await panel.getByRole('button', { name: /^Advanced/ }).click()
    await panel.getByRole('button', { name: /^Launch/ }).click()
    await panel.getByRole('button', { name: /, Launch operator$/ }).click()
    await page.getByRole('menuitem', { name: 'before', exact: true }).click()
    await panel.getByLabel('Launch before').fill('2026-11-03')
    // Only the card launching before 2026-11-03 remains.
    await expect(page.getByText('Early launch', { exact: true })).toBeVisible()
    await expect(page.getByText('Late Bob', { exact: true })).toHaveCount(0)

    await panel.getByRole('button', { name: /^Owner/ }).click()
    await panel.getByRole('textbox', { name: 'Owner' }).fill('Bob')
    // And: nothing satisfies both fields.
    await expect(page.getByText('Early launch', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Late Bob', { exact: true })).toHaveCount(0)

    // The panel's Active section lists the filters that were active when it opened: reopen it.
    await page.getByRole('button', { name: /^Filters/ }).click()
    await expect(panel).toHaveCount(0)
    await page.getByRole('button', { name: /^Filters/ }).click()
    await expect(panel).toBeVisible()
    await panel.getByRole('group', { name: 'Match filters with' }).getByRole('button', { name: 'Or' }).click()
    await expect(page.getByText('Early launch', { exact: true })).toBeVisible()
    await expect(page.getByText('Late Bob', { exact: true })).toBeVisible()
    await expect(page.getByText('Late Ann', { exact: true })).toHaveCount(0)
    await expect(page).toHaveURL(/f_join=or/)
  })
})
