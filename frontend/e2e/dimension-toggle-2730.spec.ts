import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2730: create a dropdown as a dimension from Board Settings → Card fields,
// map a choice to Done, and see the row marked in the list.

const board = { ...BOARD_FULL, custom_field_definitions: [] } as unknown as typeof BOARD_FULL

test.describe('dimension toggle in Card fields (#2730)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('create a dropdown as a dimension', async ({ page }) => {
    let sent: Record<string, unknown> | null = null
    await routeAuth(page)
    await routeBoard(page, board)
    await page.route('**/custom-fields/', (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      sent = route.request().postDataJSON()
      return route.fulfill({
        status: 201, contentType: 'application/json',
        body: JSON.stringify({
          id: 1, uid: 'cfuid0000001', position: 0, show_on_card: false, is_required: false, help_text: '',
          number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
          created_at: '2026-01-01T00:00:00Z', ...sent,
        }),
      })
    })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
    await page.keyboard.press('Control+,')
    await page.getByRole('tab', { name: /^Card fields/ }).click()

    await page.getByRole('button', { name: '+ Add field' }).click()
    await page.getByPlaceholder('e.g. Sprint').fill('Security review')
    await page.getByRole('group', { name: 'Field type' }).getByRole('button', { name: /Dropdown/ }).click()
    await page.getByRole('switch', { name: 'Use as a check' }).click()
    await expect(page.getByRole('switch', { name: 'Use as a check' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('button', { name: 'Paste a list' }).click()
    await page.getByPlaceholder('One choice per line').fill('Pending\nApproved')
    await page.getByRole('button', { name: 'Add 2 choices' }).click()
    await page.getByRole('combobox', { name: 'Open, Resolution for Approved' }).click()
    await page.getByRole('option', { name: 'Done' }).click()
    await expect(page.getByRole('combobox', { name: 'Done, Resolution for Approved' })).toBeVisible()
    await page.getByRole('button', { name: 'Save field' }).click()

    await expect.poll(() => sent).toMatchObject({
      name: 'Security review', field_type: 'dropdown', choices: ['Pending', 'Approved'],
      is_dimension: true, choice_resolutions: { Approved: 'satisfied' },
    })
    await expect(page.getByText('Check', { exact: true })).toBeVisible()
  })
})
