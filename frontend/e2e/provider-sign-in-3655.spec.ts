import { test, expect } from './fixtures/test'
import type { Page, Route } from '@playwright/test'
import { routeAuth } from './helpers'
import { AUTH_PROVIDERS, SITE_CONFIG } from './fixtures/board'

// The provider buttons on the login page start the sign-in through the API (#3655).

const LONG_SSO = 'NorthwindTradersInternationalSingleSignOnPortal'
const PROVIDER_URL = 'https://idp.example.com/authorize?state=s'

async function openLogin(page: Page, start: (route: Route) => Promise<void> | void) {
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/v1/auth/site-config/', (route) => route.fulfill({ json: SITE_CONFIG }))
  await page.route('**/api/v1/auth/providers/', (route) =>
    route.fulfill({ json: { ...AUTH_PROVIDERS, github: true, oidc: true, oidc_name: LONG_SSO } }))
  await page.route('**/api/v1/auth/providers/*/login/', start)
  await page.goto('/')
}

test('a provider button goes straight to the provider', async ({ page }) => {
  let sent: unknown
  await page.route('https://idp.example.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Provider sign-in</h1>' }))
  await openLogin(page, (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ json: { authorization_url: PROVIDER_URL } })
  })
  await page.getByRole('button', { name: 'Continue with GitHub' }).click()
  await expect(page.getByRole('heading', { name: 'Provider sign-in' })).toBeVisible()
  expect(page.url()).toBe(PROVIDER_URL)
  expect(sent).toEqual({})
})

for (const width of [320, 390]) {
  test(`opening and failing fit at ${width}px with a long SSO name`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    await openLogin(page, async (route) => {
      await held
      await route.fulfill({ status: 502, json: { detail: 'x' } })
    })
    const fits = async (name: string) => {
      const button = page.getByRole('button', { name })
      await expect(button).toBeVisible()
      const box = (await button.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      return button
    }
    await (await fits(`Continue with ${LONG_SSO}`)).click()
    await expect(await fits(`Opening ${LONG_SSO}…`)).toBeFocused()
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toHaveAttribute('aria-disabled', 'true')

    answer()
    const alert = page.getByTestId('auth-error')
    await expect(alert).toContainText(`Couldn't reach ${LONG_SSO}.`)
    expect(await alert.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await expect(await fits(`Continue with ${LONG_SSO}`)).toBeFocused()
  })
}
