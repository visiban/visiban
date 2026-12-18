/**
 * The `test` every spec imports (#2533), in place of the one from '@playwright/test'.
 *
 * It fails a spec on any API request that no mock answered. Without this, such a request left the
 * page: in CI nothing listens (refused, ignored), but with the local Docker stack up it reached the
 * dev API on :8000, got a 401, and the app signed the test user out.
 *
 * The guard is a *context* route, so every `page.route()` a spec or helper registers wins over it,
 * whatever the order. `route.fallback()` from a page route still lands here; `route.continue()`
 * goes to the network and is not caught.
 *
 * Between the two sit the empty-read defaults (fixtures/emptyReads.ts, #2882): context routes too,
 * registered after the guard, so they answer the board and card reads no spec cares about and still
 * lose to every page route.
 */
import { test as base, expect } from '@playwright/test'
import { routeEmptyReads } from './emptyReads'

export * from '@playwright/test'

export const test = base.extend<{ apiGuard: void }>({
  apiGuard: [
    async ({ context }, use) => {
      const escaped = new Set<string>()
      await context.route(
        // The path test, not a `**/api/**` glob: a glob also matches Vite's /src/api/*.ts modules.
        (url) => url.pathname.startsWith('/api/'),
        async (route) => {
          const request = route.request()
          escaped.add(`${request.method()} ${request.url()}`)
          await route.abort('connectionrefused')
        },
      )
      // After the guard, so they are tried before it; context routes, so every page.route() a spec or
      // helper registers wins over them whatever the order (#2882). See fixtures/emptyReads.ts.
      await routeEmptyReads(context)
      await use()
      expect([...escaped].sort(), 'API requests escaped the page.route() mocks (#2533)').toEqual([])
    },
    { auto: true },
  ],
})
