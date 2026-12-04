import { test } from './fixtures/test'

// #2533: the guard itself. `test.fail()` passes only when the test fails, so this goes red if an
// unmocked API request stops failing a spec.
test('a request that no mock answers fails the spec', async ({ page }) => {
  test.fail()
  await page.goto('/login')
  await page.evaluate(() => fetch('/api/v1/not-mocked-2533/', { method: 'POST' }).catch(() => {}))
})
