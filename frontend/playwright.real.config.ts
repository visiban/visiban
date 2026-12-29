import { defineConfig, devices } from '@playwright/test'

/**
 * Real-backend golden journeys (#1422). Unlike playwright.config.ts, nothing
 * here is mocked: the browser talks to Django (daphne) over HTTP and WebSocket,
 * backed by the Postgres and Valkey you point it at. See
 * docs/development/testing.md.
 *
 * E2E_DATABASE_URL is required on purpose: without it the backend would read
 * backend/.env and seed journey data into a development database.
 */
const DATABASE_URL = process.env.E2E_DATABASE_URL
if (!DATABASE_URL) {
  throw new Error('Set E2E_DATABASE_URL to a throwaway database (docs/development/testing.md).')
}

const FRONTEND_PORT = Number(process.env.E2E_FRONTEND_PORT) || 5273
const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT) || 8111
const BACKEND_URL = `http://localhost:${BACKEND_PORT}`
// The stub identity provider connect-account.spec.ts signs in against (#3146).
const IDP_PORT = Number(process.env.E2E_IDP_PORT) || 8112
const IDP_URL = `http://localhost:${IDP_PORT}`
// Two hostnames of one site (#3579), for split-hostnames.spec.ts: a second
// backend with CSRF_COOKIE_DOMAIN and a second build that calls it. Browsers
// resolve *.localhost to loopback themselves; Node's health checks use localhost.
// Playwright's WebKit treats two *.localhost hosts as different sites and sends
// no session cookie, so it runs only with another domain that resolves to
// loopback (E2E_SPLIT_DOMAIN=lvh.me, which needs DNS).
const SPLIT_DOMAIN = process.env.E2E_SPLIT_DOMAIN || 'e2e.localhost'
const SPLIT_BROWSERS = [
  ['chromium', 'Desktop Chrome'],
  ['firefox', 'Desktop Firefox'],
  ...(SPLIT_DOMAIN.endsWith('.localhost') ? [] : [['webkit', 'Desktop Safari']]),
]
const SPLIT_FRONTEND_PORT = Number(process.env.E2E_SPLIT_FRONTEND_PORT) || 5274
const SPLIT_BACKEND_PORT = Number(process.env.E2E_SPLIT_BACKEND_PORT) || 8113
const SPLIT_APP = `http://app.${SPLIT_DOMAIN}:${SPLIT_FRONTEND_PORT}`
const SPLIT_API = `http://api.${SPLIT_DOMAIN}:${SPLIT_BACKEND_PORT}`
const SPLIT_SPEC = 'split-hostnames.spec.ts'
const PYTHON = process.env.E2E_PYTHON || 'python'
// Configures the generic OIDC provider, for the suite's servers only.
const OIDC_ENV = { OIDC_CLIENT_ID: 'e2e-client', OIDC_CLIENT_SECRET: 'e2e-not-a-secret', OIDC_SERVER_URL: IDP_URL }

// Set on this process too, so the per-journey seed (journeys.ts) reaches the
// same database as the server.
Object.assign(process.env, {
  DATABASE_URL,
  REDIS_URL: process.env.E2E_REDIS_URL || 'redis://localhost:6379/14',
  REDIS_CACHE_URL: process.env.E2E_REDIS_CACHE_URL || 'redis://localhost:6379/15',
  DJANGO_SECRET_KEY: 'e2e-real-not-a-secret',
  DEBUG: 'True',
  ALLOWED_HOSTS: 'localhost',
  CORS_ALLOWED_ORIGINS: `http://localhost:${FRONTEND_PORT}`,
  CSRF_TRUSTED_ORIGINS: `http://localhost:${FRONTEND_PORT}`,
  FRONTEND_URL: `http://localhost:${FRONTEND_PORT}`,
  EMAIL_VERIFICATION: 'none',
  VISIBAN_DISABLE_THROTTLING: 'True',
})

export default defineConfig({
  testDir: './e2e-real',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  // One worker: a few journeys, one daphne process.
  workers: 1,
  reporter: [
    ['list', {}],
    ...(process.env.CI ? [['junit', { outputFile: 'test-results-real/junit.xml' }] as [string, object]] : []),
  ],
  outputDir: 'test-results-real',
  use: { baseURL: `http://localhost:${FRONTEND_PORT}`, trace: 'retain-on-failure' },
  // The journeys run on Chromium. Only the browser-dependent spec (CORS, CSRF,
  // cookies and referrer policy, #3146) also runs on Firefox and WebKit.
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: SPLIT_SPEC },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: 'connect-account.spec.ts' },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: 'connect-account.spec.ts' },
    ...SPLIT_BROWSERS.map(([browser, device]) => ({
      name: `${browser}-split`,
      use: { ...devices[device], baseURL: SPLIT_APP },
      testMatch: SPLIT_SPEC,
    })),
  ],
  webServer: [
    {
      command: 'node e2e-real/stub-idp.mjs',
      env: { E2E_IDP_PORT: String(IDP_PORT) },
      url: `${IDP_URL}/.well-known/openid-configuration`,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `${PYTHON} manage.py migrate --noinput && ${PYTHON} -m daphne -b 127.0.0.1 -p ${BACKEND_PORT} visiban.asgi:application`,
      cwd: '../backend',
      env: OIDC_ENV,
      url: `${BACKEND_URL}/api/health/liveness/`,
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      // A production build, not the dev server: the dev server compiles on
      // first load, which alone can outlast a journey on a busy machine.
      command: `npx vite build && npx vite preview --config e2e-real/vite.preview.config.ts --port ${FRONTEND_PORT} --strictPort`,
      env: { VITE_API_URL: BACKEND_URL },
      url: `http://localhost:${FRONTEND_PORT}`,
      reuseExistingServer: false,
      timeout: 300_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      // Same database, already migrated by the backend above.
      command: `${PYTHON} -m daphne -b 127.0.0.1 -p ${SPLIT_BACKEND_PORT} visiban.asgi:application`,
      cwd: '../backend',
      env: {
        ...OIDC_ENV,
        ALLOWED_HOSTS: `api.${SPLIT_DOMAIN},localhost`,
        CORS_ALLOWED_ORIGINS: SPLIT_APP,
        CSRF_TRUSTED_ORIGINS: SPLIT_APP,
        CSRF_COOKIE_DOMAIN: SPLIT_DOMAIN,
        FRONTEND_URL: SPLIT_APP,
      },
      url: `http://localhost:${SPLIT_BACKEND_PORT}/api/health/liveness/`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `npx vite build --outDir dist-split && npx vite preview --outDir dist-split --config e2e-real/vite.preview.config.ts --port ${SPLIT_FRONTEND_PORT} --strictPort`,
      env: { VITE_API_URL: SPLIT_API },
      url: `http://localhost:${SPLIT_FRONTEND_PORT}`,
      reuseExistingServer: false,
      timeout: 300_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
})
