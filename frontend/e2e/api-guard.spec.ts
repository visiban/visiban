import { AUTH_PROVIDERS, SITE_CONFIG } from './fixtures/board'
import { test } from './fixtures/test'

// #2533: the guard itself. `test.fail()` passes only when the test fails, so this goes red if an
// unmocked API request stops failing a spec.
test('a request that no mock answers fails the spec', async ({ page }) => {
  test.fail()
  // The login page's own reads are mocked, so the POST below is the only request that can escape.
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/v1/auth/site-config/', (route) => route.fulfill({ json: SITE_CONFIG }))
  await page.route('**/api/v1/auth/providers/', (route) => route.fulfill({ json: AUTH_PROVIDERS }))
  await page.route('**/api/v1/version/', (route) => route.fulfill({ json: { version: '1.1.0' } }))
  await page.goto('/login')
  await page.evaluate(() => fetch('/api/v1/not-mocked-2533/', { method: 'POST' }).catch(() => {}))
})

// #2882: the guard has no read allowlist any more. An unmocked GET fails a spec like a write does,
// including the paths REFUSED_READS used to let through.
test('an unmocked read fails the spec too', async ({ page }) => {
  test.fail()
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/v1/auth/site-config/', (route) => route.fulfill({ json: SITE_CONFIG }))
  await page.route('**/api/v1/auth/providers/', (route) => route.fulfill({ json: AUTH_PROVIDERS }))
  await page.route('**/api/v1/version/', (route) => route.fulfill({ json: { version: '1.1.0' } }))
  await page.goto('/login')
  await page.evaluate(() => fetch('/api/v1/boards/1/children-view/').catch(() => {}))
})
