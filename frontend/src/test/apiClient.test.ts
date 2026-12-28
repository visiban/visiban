import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { InternalAxiosRequestConfig, AxiosHeaders } from 'axios'

// We test the interceptor logic by importing the client and inspecting its
// configuration.  The client module creates a real axios instance so we can
// exercise the request interceptor directly via `client.interceptors`.

describe('API client', () => {
  beforeEach(() => {
    // Clear any cookies between tests
    document.cookie = 'csrftoken=; Max-Age=0'
  })

  // Helper: dynamically import client to get a fresh reference each suite run.
  // Because the module is statically initialized we import once and reuse.
  async function getClient() {
    const mod = await import('../api/client')
    return mod.default
  }

  it('has baseURL defaulting to localhost:8000', async () => {
    const client = await getClient()
    // The env var VITE_API_URL is not set in test, so the fallback is used.
    expect(client.defaults.baseURL).toBe('http://localhost:8000')
  })

  it('has withCredentials enabled', async () => {
    const client = await getClient()
    expect(client.defaults.withCredentials).toBe(true)
  })

  it('has Content-Type application/json by default', async () => {
    const client = await getClient()
    expect(client.defaults.headers['Content-Type']).toBe('application/json')
  })

  describe('request interceptor', () => {
    it('deletes Content-Type header when data is FormData', async () => {
      const client = await getClient()
      // Build a minimal config that mimics what axios creates
      const config: InternalAxiosRequestConfig = {
        headers: { 'Content-Type': 'application/json' } as unknown as AxiosHeaders,
        data: new FormData(),
      }

      // Run the interceptor chain manually
      const handlers = (client.interceptors.request as unknown as { handlers: Array<{ fulfilled: (c: InternalAxiosRequestConfig) => InternalAxiosRequestConfig }> }).handlers
      let result = config
      for (const h of handlers) {
        if (h.fulfilled) result = h.fulfilled(result)
      }

      expect(result.headers['Content-Type']).toBeUndefined()
    })

    it('preserves Content-Type header for non-FormData requests', async () => {
      const client = await getClient()
      const config: InternalAxiosRequestConfig = {
        headers: { 'Content-Type': 'application/json' } as unknown as AxiosHeaders,
        data: { foo: 'bar' },
      }

      const handlers = (client.interceptors.request as unknown as { handlers: Array<{ fulfilled: (c: InternalAxiosRequestConfig) => InternalAxiosRequestConfig }> }).handlers
      let result = config
      for (const h of handlers) {
        if (h.fulfilled) result = h.fulfilled(result)
      }

      expect(result.headers['Content-Type']).toBe('application/json')
    })

    it('includes X-CSRFToken header when csrftoken cookie exists', async () => {
      document.cookie = 'csrftoken=abc123'
      const client = await getClient()
      const config: InternalAxiosRequestConfig = {
        headers: {} as unknown as AxiosHeaders,
        data: null,
      }

      const handlers = (client.interceptors.request as unknown as { handlers: Array<{ fulfilled: (c: InternalAxiosRequestConfig) => InternalAxiosRequestConfig }> }).handlers
      let result = config
      for (const h of handlers) {
        if (h.fulfilled) result = h.fulfilled(result)
      }

      expect(result.headers['X-CSRFToken']).toBe('abc123')
    })

    it('prefers the shared-domain cookie only when the API is on another hostname (#3579)', async () => {
      const client = await getClient()
      const jar = vi.spyOn(document, 'cookie', 'get')
      for (const cookie of [
        'csrftoken=hostonly; other=1; csrftoken_shared=shared',
        'csrftoken_shared=shared; csrftoken=hostonly',
      ]) {
        jar.mockReturnValue(cookie)
        for (const [baseURL, expected] of [
          [`http://api.${window.location.hostname}`, 'shared'],
          [`http://${window.location.hostname}:8000`, 'hostonly'],
        ]) {
          let sent: unknown
          await client.get('/x', {
            baseURL,
            adapter: async (config) => {
              sent = config.headers['X-CSRFToken']
              return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
            },
          })
          expect(sent).toBe(expected)
        }
      }
      vi.restoreAllMocks()
    })

    it('uses the last shared-domain cookie, as Django does (#3579)', async () => {
      // Two of them exist after CSRF_COOKIE_DOMAIN changes value.
      const client = await getClient()
      vi.spyOn(document, 'cookie', 'get').mockReturnValue('csrftoken_shared=old; other=1; csrftoken_shared=new')
      let sent: unknown
      await client.get('/x', {
        baseURL: `http://api.${window.location.hostname}`,
        adapter: async (config) => {
          sent = config.headers['X-CSRFToken']
          return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
        },
      })
      expect(sent).toBe('new')
      vi.restoreAllMocks()
    })

    it('does not include X-CSRFToken when no csrftoken cookie', async () => {
      const client = await getClient()
      const config: InternalAxiosRequestConfig = {
        headers: {} as unknown as AxiosHeaders,
        data: null,
      }

      const handlers = (client.interceptors.request as unknown as { handlers: Array<{ fulfilled: (c: InternalAxiosRequestConfig) => InternalAxiosRequestConfig }> }).handlers
      let result = config
      for (const h of handlers) {
        if (h.fulfilled) result = h.fulfilled(result)
      }

      expect(result.headers['X-CSRFToken']).toBeUndefined()
    })
  })

  describe('response interceptor — maintenance mode (#783)', () => {
    async function runRejection(response: unknown) {
      const client = await getClient()
      const handlers = (client.interceptors.response as unknown as {
        handlers: Array<{ rejected?: (e: unknown) => unknown }>
      }).handlers
      const error = { response }
      for (const h of handlers) {
        if (h.rejected) {
          try {
            await h.rejected(error)
          } catch {
            // The interceptor re-rejects by design; the side effect is what we assert.
          }
        }
      }
    }

    it('dispatches maintenance:active with the notice on a maintenance 503', async () => {
      const received: string[] = []
      const listener = (e: Event) =>
        received.push((e as CustomEvent<{ message: string }>).detail.message)
      window.addEventListener('auth:maintenanceBlocked', listener)

      await runRejection({
        status: 503,
        data: { code: 'maintenance_mode', detail: 'Back by 14:00 UTC.' },
      })

      window.removeEventListener('auth:maintenanceBlocked', listener)
      expect(received).toEqual(['Back by 14:00 UTC.'])
    })

    it('ignores a 503 that is not a maintenance response', async () => {
      // A proxy or an overloaded backend also returns 503; showing a
      // maintenance banner for those would be a lie.
      let fired = false
      const listener = () => { fired = true }
      window.addEventListener('auth:maintenanceBlocked', listener)

      await runRejection({ status: 503, data: '<html>502 Bad Gateway</html>' })

      window.removeEventListener('auth:maintenanceBlocked', listener)
      expect(fired).toBe(false)
    })

    it('does not dispatch maintenance:active for other status codes', async () => {
      let fired = false
      const listener = () => { fired = true }
      window.addEventListener('auth:maintenanceBlocked', listener)

      await runRejection({ status: 403, data: { code: 'permission_denied' } })

      window.removeEventListener('auth:maintenanceBlocked', listener)
      expect(fired).toBe(false)
    })

    it('still re-rejects so callers keep their own error handling', async () => {
      const client = await getClient()
      const handlers = (client.interceptors.response as unknown as {
        handlers: Array<{ rejected?: (e: unknown) => unknown }>
      }).handlers
      const error = { response: { status: 503, data: { code: 'maintenance_mode', detail: 'x' } } }
      const rejected = handlers.find((h) => h.rejected)?.rejected
      await expect(rejected?.(error)).rejects.toBe(error)
    })
  })

  describe('response interceptor — session store unavailable (#2143)', () => {
    async function runRejection(response: unknown) {
      const client = await getClient()
      const handlers = (client.interceptors.response as unknown as {
        handlers: Array<{ rejected?: (e: unknown) => unknown }>
      }).handlers
      for (const h of handlers) {
        if (h.rejected) {
          try {
            await h.rejected({ response })
          } catch {
            // re-rejects by design
          }
        }
      }
    }

    function countEvents(name: string) {
      const counter = { n: 0 }
      const listener = () => { counter.n += 1 }
      window.addEventListener(name, listener)
      return { counter, stop: () => window.removeEventListener(name, listener) }
    }

    it('a session_unavailable 503 does not sign the user out', async () => {
      const expired = countEvents('auth:sessionExpired')
      const maintenance = countEvents('auth:maintenanceBlocked')
      await runRejection({ status: 503, data: { code: 'session_unavailable', detail: 'x' } })
      expired.stop()
      maintenance.stop()
      expect(expired.counter.n).toBe(0)
      expect(maintenance.counter.n).toBe(0)
    })

    it('a 401 still signs the user out', async () => {
      const expired = countEvents('auth:sessionExpired')
      await runRejection({ status: 401, data: { detail: 'Authentication credentials were not provided.' } })
      expired.stop()
      expect(expired.counter.n).toBe(1)
    })

    it('isSessionUnavailableError matches the code, not 503 alone', async () => {
      const { isSessionUnavailableError } = await import('../api/client')
      expect(isSessionUnavailableError({ response: { status: 503, data: { code: 'session_unavailable' } } })).toBe(true)
      expect(isSessionUnavailableError({ response: { status: 503, data: { code: 'maintenance_mode' } } })).toBe(false)
      expect(isSessionUnavailableError({ response: { status: 503, data: '<html></html>' } })).toBe(false)
      expect(isSessionUnavailableError({ response: { status: 401, data: { code: 'session_unavailable' } } })).toBe(false)
      expect(isSessionUnavailableError(new Error('network'))).toBe(false)
      expect(isSessionUnavailableError(null)).toBe(false)
    })
  })
})
