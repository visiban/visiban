import { describe, expect, it } from 'vitest'
import { activityLabel } from '../utils/cardTimelineLabels'

const row = (from_value: string, to_value: string, item_text: string | null = 'Card B') =>
  ({ from_value, to_value, item_text }) as Record<string, unknown>

describe('comment and relation history labels (#3136, #3137)', () => {
  it('names comment edits and deletions without their text', () => {
    expect(activityLabel('comment_edited', row('', '', null))).toBe('Comment edited')
    expect(activityLabel('comment_deleted', row('', '', null))).toBe('Comment deleted')
  })

  it('tells an added relation from this card\'s side', () => {
    expect(activityLabel('relation_added', row('', 'blocks'))).toBe('Blocks: Card B')
    expect(activityLabel('relation_added', row('', 'blocked_by'))).toBe('Blocked by: Card B')
    expect(activityLabel('relation_added', row('', 'relates_to'))).toBe('Relates to: Card B')
  })

  it('tells a removed relation from this card\'s side', () => {
    expect(activityLabel('relation_removed', row('blocks', ''))).toBe('No longer blocks: Card B')
    expect(activityLabel('relation_removed', row('blocked_by', ''))).toBe('No longer blocked by: Card B')
    expect(activityLabel('relation_removed', row('relates_to', ''))).toBe('No longer relates to: Card B')
  })

  it('falls back when the title or side is missing', () => {
    expect(activityLabel('relation_added', row('', 'unknown', null))).toBe('Related to: a card')
    expect(activityLabel('relation_removed', row('', '', null))).toBe('No longer related to: a card')
  })
})
