import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, USER } from './fixtures/board'

// #3199 — the Filters panel's Advanced open state lives on the account: it survives a reload and shows in a
// second browser context. A stateful stand-in for PATCH /auth/me/ plays the server shared by both contexts.
test.describe('Filters Advanced open state on the account (#3199)', () => {
  test('survives a reload and shows in a second browser context', async ({ browser }) => {
    let stored = false
    const patches: unknown[] = []
    const newPage = async () => {
      const context = await browser.newContext()
      const page = await context.newPage()
      await routeAuth(page)
      await routeBoard(page, BOARD_FULL)
      const withState = async (route: import('@playwright/test').Route) => {
        const req = route.request()
        if (req.method() === 'PATCH') {
          patches.push(req.postDataJSON())
          stored = (req.postDataJSON() as { advanced_filters_open: boolean }).advanced_filters_open
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...USER, has_completed_tour: true, advanced_filters_open: stored }) })
      }
      await page.route('**/api/v1/auth/me/', withState)
      await page.route('**/api/v1/auth/user/', withState)
      return { context, page }
    }
    const open = async (page: import('@playwright/test').Page) => {
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByRole('button', { name: /^Filters/ }).click()
      return page.getByRole('dialog', { name: 'Filters' })
    }

    const first = await newPage()
    let panel = await open(first.page)
    await expect(panel.getByRole('button', { name: /^Advanced/ })).toHaveAttribute('aria-expanded', 'false')
    await panel.getByRole('button', { name: /^Advanced/ }).click()
    await first.page.keyboard.press('Escape')
    await expect.poll(() => patches.length).toBe(1)

    await first.page.reload()
    panel = await open(first.page)
    await expect(panel.getByRole('button', { name: /^Advanced/ })).toHaveAttribute('aria-expanded', 'true')

    const second = await newPage()
    panel = await open(second.page)
    await expect(panel.getByRole('button', { name: /^Advanced/ })).toHaveAttribute('aria-expanded', 'true')
    await first.context.close()
    await second.context.close()
  })
})
