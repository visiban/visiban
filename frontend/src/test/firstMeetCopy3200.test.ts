import { describe, it, expect } from 'vitest'
import { entryRequirementsTip, listNames, subColumnsTip, tracksTip } from '../utils/firstMeetCopy'
import { pickTip } from '../hooks/useFirstMeetMessage'
import type { Column } from '../types'

// #3200: the first-meet tips' wording, from the canvas, has one home (utils/firstMeetCopy) and names the board's own
// columns, steps, tracks and fields.
describe('firstMeetCopy (#3200)', () => {
  it('lists names in plain English', () => {
    expect(listNames([])).toBe('')
    expect(listNames(['A'])).toBe('A')
    expect(listNames(['A', 'B'])).toBe('A and B')
    expect(listNames(['A', 'B', 'C'])).toBe('A, B and C')
  })

  it('sub-columns: the canvas sentence with the real steps', () => {
    expect(subColumnsTip('Review', ['Ready', 'Doing'])).toBe('Review has steps inside it: Ready and Doing. Move a card between them the same way you move it between columns.')
  })

  it('tracks: one track or several, each shown as open or done', () => {
    expect(tracksTip('Build', ['Design'])).toBe('Build has a track: Design. Each one shows on the card as open or done.')
    expect(tracksTip('Build', ['Design', 'Legal'])).toBe('Build has tracks: Design and Legal. Each one shows on the card as open or done.')
  })

  it('entry requirements: the canvas sentence, naming the fields, and still true with none to name', () => {
    expect(entryRequirementsTip('Review', ['Design link'])).toBe("Review asks for Design link before a card can enter. If one is missing, you'll see it when you pick the card up.")
    expect(entryRequirementsTip('Review', ['Design link', 'Budget'])).toBe("Review asks for Design link and Budget before a card can enter. If one is missing, you'll see it when you pick the card up.")
    expect(entryRequirementsTip('Review', [])).toBe("Review asks for some fields before a card can enter. If one is missing, you'll see it when you pick the card up.")
  })

  it('never names a person and uses none of the configuration words', () => {
    const all = [subColumnsTip('R', ['a', 'b']), tracksTip('R', ['a']), entryRequirementsTip('R', ['f']), entryRequirementsTip('R', [])].join(' ')
    expect(all).not.toMatch(/entry requirement|sub-column|commitment point|dimension/i)
  })

  it('the board tip uses the shared builder (a rule on a field the person cannot see names no field)', () => {
    const column = { id: 9, name: 'Ship', position: 0, entry_enforcement: 'warn', entry_requirements: [{ field_uid: 'gone' }] } as unknown as Column
    const tip = pickTip({ columns: [column], custom_field_definitions: [], custom_field_sets: [] } as never, new Set(), { showSubColumns: true, hiddenColumnIds: new Set(), collapsedColumnIds: new Set(), columnRulesShown: true })
    expect(tip?.text).toBe(entryRequirementsTip('Ship', []))
  })
})
