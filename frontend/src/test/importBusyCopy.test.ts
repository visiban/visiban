import { describe, expect, it } from 'vitest'
import { describeTrelloError } from '../components/Board/trello/trelloImportCopy'
import { describeGroupImportError } from '../utils/groupBundleCopy'

const detail = '4 file imports are already running on this site. Try again in a minute.'
const busy = { response: { status: 429, data: { code: 'import_busy', detail }, headers: { 'retry-after': '60' } } }

describe('an import answered as busy', () => {
  it('shows the server message for a Trello preview and confirm, not the hourly limit', () => {
    expect(describeTrelloError(busy, 'preview')).toEqual({ tone: 'warning', text: detail })
    expect(describeTrelloError(busy, 'confirm')).toEqual({ tone: 'warning', text: detail })
  })

  it('shows the server message for a group import', () => {
    expect(describeGroupImportError(busy, { boardNames: [], limit: '25 MB' })).toEqual({ tone: 'warning', text: detail })
  })

  it('keeps the hourly limit copy for a throttled request', () => {
    const throttled = { response: { status: 429, data: { detail: 'Request was throttled.' }, headers: {} } }
    expect(describeTrelloError(throttled, 'confirm')?.text).toMatch(/^Import limit reached/)
    expect(describeGroupImportError(throttled, { boardNames: [], limit: '25 MB' })?.text).toMatch(/hourly import limit/)
  })
})
