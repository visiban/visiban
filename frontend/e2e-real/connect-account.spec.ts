/**
 * Connect account in a real browser with the API on another origin (#3146,
 * follow-up to #2233). Runs in Chromium, Firefox and WebKit.
 *
 * What this proves: the SPA and the API on the same host and different ports
 * (http://localhost:5273 and :8111), so different ORIGINS but the same SITE,
 * with `Referrer-Policy: same-origin` on the SPA document. CORS applies.
 *
 * Two hostnames (app.example.com and api.example.com) need CSRF_COOKIE_DOMAIN
 * and are covered by split-hostnames.spec.ts (#3579). A different-SITE split is
 * not covered: the session cookie is SameSite=Lax. Neither are TLS and Secure
 * cookies.
 *
 * Playwright's WebKit is not Safari, and its Firefox is a patched build.
 *
 * CORS preflights: Playwright does not report them as requests in every
 * engine, so none is asserted directly. The evidence is that a cross-origin
 * POST carrying the non-safelisted X-CSRFToken header, with credentials,
 * returned a readable 200: a browser sends that only after a preflight allows
 * it, and Django refuses it without the cookie, the token and a trusted Origin.
 */
import { test } from '@playwright/test'
import { connectProvider, seed, signIn, startProviderSignIn } from './journeys'

const API = `http://localhost:${Number(process.env.E2E_BACKEND_PORT) || 8111}`

test('connect a provider when the API is on another origin', async ({ page, baseURL }) => {
  const data = seed()
  await signIn(page, data, 'member')
  await connectProvider(page, data, API, baseURL!)
})

test('sign in with a provider when the API is on another origin', async ({ page, baseURL }) => {
  await startProviderSignIn(page, API, baseURL!)
})
