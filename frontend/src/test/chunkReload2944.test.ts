import { describe, it, expect, vi, afterEach } from 'vitest'
import { CHUNK_RELOAD_KEY, clearChunkReloadFlag, reloadOnceForChunkFailure } from '../utils/chunkReload'

// #2944: reload once on a stale lazy chunk, never loop.

function stubReload() {
  const reload = vi.fn()
  vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location)
  return reload
}

describe('reloadOnceForChunkFailure (#2944)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('reloads and sets the flag on the first failure', () => {
    const reload = stubReload()
    expect(reloadOnceForChunkFailure()).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBe('1')
  })

  it('does not reload a second time while the flag is set', () => {
    const reload = stubReload()
    reloadOnceForChunkFailure()
    expect(reloadOnceForChunkFailure()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads again after the flag is cleared by a successful load', () => {
    const reload = stubReload()
    reloadOnceForChunkFailure()
    clearChunkReloadFlag()
    expect(reloadOnceForChunkFailure()).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not reload when storage cannot be read, since the guard could not be kept', () => {
    const reload = stubReload()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(reloadOnceForChunkFailure()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not reload when the flag cannot be written', () => {
    const reload = stubReload()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(reloadOnceForChunkFailure()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('clearChunkReloadFlag tolerates unavailable storage', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked') })
    expect(() => clearChunkReloadFlag()).not.toThrow()
  })
})
