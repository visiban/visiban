/**
 * The web app and the API on two hostnames of one site (#3579):
 * app.e2e.localhost and api.e2e.localhost, with CSRF_COOKIE_DOMAIN=e2e.localhost
 * on the backend. Configured for Chromium and Firefox; WebKit only with
 * E2E_SPLIT_DOMAIN=lvh.me (see playwright.real.config.ts). Passed locally in
 * Chromium, WebKit and Firefox (the last from the playwright:v1.59.1-noble
 * image). These are Playwright's builds. TLS and Secure cookies are not covered.
 *
 * Both hosts start with the host-only `csrftoken` cookie an existing browser may
 * hold from before the setting was turned on. The shared cookie has its own
 * name, `csrftoken_shared`, because WebKit does not list two same-named cookies
 * oldest first.
 */
import { expect, test } from '@playwright/test'
import { cardFace, cell, connectProvider, seed, signIn, startProviderSignIn } from './journeys'

const DOMAIN = process.env.E2E_SPLIT_DOMAIN || 'e2e.localhost'
const API_HOST = `api.${DOMAIN}`
const API = `http://${API_HOST}:${Number(process.env.E2E_SPLIT_BACKEND_PORT) || 8113}`
const OLD_APP_TOKEN = 'a'.repeat(32)
const OLD_API_TOKEN = 'b'.repeat(32)

test('two hostnames: connect a provider and create a card', async ({ page, context, baseURL }) => {
  // Given as URLs, so both are host-only.
  await context.addCookies([
    { name: 'csrftoken', value: OLD_APP_TOKEN, url: baseURL! },
    { name: 'csrftoken', value: OLD_API_TOKEN, url: API },
  ])
  const data = seed()
  await signIn(page, data, 'member')

  const addCard = async (title: string) => {
    await page.goto(`/boards/${data.boardId}`)
    await page.getByRole('button', { name: `Add card to To do in ${data.lane.name}` }).click()
    await page.getByPlaceholder('Card title…').fill(title)
    const saved = page.waitForResponse((r) => r.url().startsWith(`${API}/`) && r.request().method() === 'POST')
    await page.keyboard.press('Enter')
    expect((await saved).status()).toBe(201)
    await page.reload()
    await expect(cardFace(cell(page, data, 'To do'), title)).toBeVisible()
  }

  await addCard('Written across hostnames')
  await connectProvider(page, data, API, baseURL!)

  // A session from before the setting: only the API host's own cookie. The
  // next page load must hand the web app a readable one again.
  await context.clearCookies({ name: /^csrftoken/ })
  await context.addCookies([{ name: 'csrftoken', value: OLD_API_TOKEN, url: API }])
  await addCard('Written by an older session')

  const domains = (await context.cookies())
    .filter((c) => c.name === 'csrftoken_shared' || c.name === 'sessionid')
    .map((c) => `${c.name} ${c.domain}`)
  // Only the CSRF cookie is shared; the session cookie stays on the API host.
  expect(domains).toContain(`csrftoken_shared .${DOMAIN}`)
  expect(domains).toContain(`sessionid ${API_HOST}`)
  expect(domains).not.toContain(`sessionid .${DOMAIN}`)
})

test('two hostnames: sign in with a provider', async ({ page, baseURL }) => {
  await startProviderSignIn(page, API, baseURL!)
})
