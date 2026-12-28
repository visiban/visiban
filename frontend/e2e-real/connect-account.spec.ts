/**
 * Connect account in a real browser with the API on another origin (#3146,
 * follow-up to #2233). Runs in Chromium, Firefox and WebKit.
 *
 * What this proves: the SPA and the API on the same host and different ports
 * (http://localhost:5273 and :8111), so different ORIGINS but the same SITE,
 * with `Referrer-Policy: same-origin` on the SPA document. CORS applies.
 *
 * What it does not prove: different hostnames (app.example.com and
 * api.example.com). Cookies ignore the port, so here the SPA can read the
 * `csrftoken` cookie the API set and copy it into X-CSRFToken. Across
 * hostnames it could not. A different-SITE split is not covered either: the
 * session cookie is SameSite=Lax. TLS and Secure cookies are not covered.
 *
 * Playwright's WebKit is not Safari, and its Firefox is a patched build.
 *
 * CORS preflights: Playwright does not report them as requests in every
 * engine, so none is asserted directly. The evidence is that a cross-origin
 * POST carrying the non-safelisted X-CSRFToken header, with credentials,
 * returned a readable 200: a browser sends that only after a preflight allows
 * it, and Django refuses it without the cookie, the token and a trusted Origin.
 */
import { expect, test } from '@playwright/test'
import { seed, signIn } from './journeys'

const API = `http://localhost:${Number(process.env.E2E_BACKEND_PORT) || 8111}`
const IDP = `http://localhost:${Number(process.env.E2E_IDP_PORT) || 8112}`
const CONNECT_PATH = '/api/v1/auth/me/connected-accounts/oidc/connect/'

test('connect a provider when the API is on another origin', async ({ page, baseURL }) => {
  const data = seed()
  await signIn(page, data, 'member')

  const document = await page.goto('/settings?tab=security')
  expect((await document!.allHeaders())['referrer-policy']).toBe('same-origin')
  expect(new URL(page.url()).origin).not.toBe(API)

  const row = page.getByTestId('connected-account-oidc')
  await expect(row.getByText('Not connected')).toBeVisible()

  // Every top-level visit to the provider, in order.
  const providerVisits: string[] = []
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.url().startsWith(`${IDP}/authorize?`)) {
      providerVisits.push(request.url())
    }
  })

  const started = page.waitForResponse((r) => r.url() === `${API}${CONNECT_PATH}` && r.request().method() === 'POST')
  await page.getByTestId('connect-oidc').click()
  const response = await started
  const sent = await response.request().allHeaders()
  expect(sent.origin).toBe(baseURL)
  expect(sent['x-csrftoken']).toBeTruthy()
  expect(response.status()).toBe(200)
  expect(response.headers()['access-control-allow-origin']).toBe(baseURL)
  expect(response.headers()['access-control-allow-credentials']).toBe('true')

  // An account with a password confirms it first (#1710): the backend's own
  // pages, then a second trip through the provider with no second Connect.
  await page.waitForURL((url) => url.origin === API && url.pathname === '/accounts/reauthenticate/')
  expect(providerVisits).toHaveLength(1)
  expect(new URL(providerVisits[0]).searchParams.get('redirect_uri')).toBe(`${API}/accounts/oidc/oidc/login/callback/`)
  await page.locator('input[name="password"]').fill(data.password)
  await page.getByRole('button', { name: 'Confirm' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()

  await page.waitForURL(`${baseURL}/settings?tab=security`)
  expect(providerVisits).toHaveLength(2)
  await expect(row.getByText('Connected', { exact: true })).toBeVisible()
  await expect(row.getByText('Connected.', { exact: true })).toBeVisible()
  await expect(row.getByText(/^stub-[0-9a-f]+@example\.com$/)).toBeVisible()

  await page.reload()
  await expect(row.getByText('Connected', { exact: true })).toBeVisible()
  await expect(row.getByText(/^stub-[0-9a-f]+@example\.com$/)).toBeVisible()
})
