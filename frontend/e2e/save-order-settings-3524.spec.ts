import type { Route } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { openToolbarAction, routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #3524: two quick picks of the export permission go out in turn, and a refusal goes back to the one in force.

test('the second of two quick export permissions waits for the first; a refusal shows the one in force', async ({ page }) => {
  const held: Route[] = []
  await routeAuth(page)
  await routeBoard(page, BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    held.push(route)
    return undefined
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await openToolbarAction(page, 'Settings')
  await page.getByRole('dialog', { name: 'Board settings' }).getByRole('tab', { name: 'Export' }).click()
  const control = page.getByRole('combobox', { name: /, Who can export$/ })
  const pick = async (name: string) => {
    await control.click()
    await page.getByRole('option', { name }).click()
  }
  const sent = () => held.map((route) => route.request().postDataJSON().export_min_role as string)

  await pick('Admins only')
  await pick('Members and above')
  expect(sent()).toEqual(['admin'])
  await held[0].fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, export_min_role: 'admin' }) })
  await expect.poll(sent).toEqual(['admin', 'member'])
  await expect(control).toContainText('Members and above')
  await held[1].fulfill({ status: 500, contentType: 'application/json', body: '{}' })
  await expect(control).toContainText('Admins only')
  await expect(page.getByText('Failed to update export permission. Please try again.')).toBeVisible()
})
