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
 */
import { test as base, expect } from '@playwright/test'

export * from '@playwright/test'

/**
 * Reads that specs reach but do not care about. Each is answered here exactly as CI always answered
 * it (connection refused, so the app shows that section empty or failed), with the stack up or down.
 *
 * Do not add to this list for a new spec: mock the read with `page.route()` instead, and shorten the
 * list when a shared stub replaces an entry. Only GETs belong here; an unmocked write always fails.
 * Shrinking this list is tracked in #2882.
 */
const REFUSED_READS = [
  /^boards\/(flows|samples|templates)?\/?$/,
  /^boards\/\d+\/(children-view|parent-boards|invite-links|metrics\/parents|movements|columns)\/$/,
  /^boards\/\d+\/(children-setting-blockers|export-history|delete-impact|webhooks\/status)\/$/,
  // `references` (#2890) is the Links and files list's read on every card open, the same kind of
  // read as `attachments` beside it; routeBoard() stubs it, this covers specs that open a card
  // without routeBoard(). Drop it with `attachments` when #2882 gives card reads a shared stub.
  /^boards\/\d+\/cards\/\d+\/((timeline|relations|comments|checklist|blocks|attachments|references|children)\/)?$/,
]

export const test = base.extend<{ apiGuard: void }>({
  apiGuard: [
    async ({ context }, use) => {
      const escaped = new Set<string>()
      await context.route(
        // The path test, not a `**/api/**` glob: a glob also matches Vite's /src/api/*.ts modules.
        (url) => url.pathname.startsWith('/api/'),
        async (route) => {
          const request = route.request()
          const path = new URL(request.url()).pathname.replace(/^\/api\/v1\//, '')
          const refused = request.method() === 'GET' && REFUSED_READS.some((re) => re.test(path))
          if (!refused) escaped.add(`${request.method()} ${request.url()}`)
          await route.abort('connectionrefused')
        },
      )
      await use()
      expect([...escaped].sort(), 'API requests escaped the page.route() mocks (#2533)').toEqual([])
    },
    { auto: true },
  ],
})
