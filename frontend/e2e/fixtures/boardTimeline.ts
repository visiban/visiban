import { CARD, USER } from './board'

const card = { id: CARD.id, uid: CARD.uid, title: CARD.title, archived: false, deleted: false }
const move = {
  from_column: 1, from_column_name: 'Waiting on the customer to sign', to_column: 2, to_column_name: 'Ready for implementation review',
  from_swimlane: 1, from_swimlane_name: 'Northwind Traders renewal', to_swimlane: 2, to_swimlane_name: 'Contoso', movement_type: 'move', entry_unmet: null,
}
const base = { ts: '2026-01-02T15:30:00Z', actor: USER, imported_from_username: null }

/** One page of `GET /boards/{id}/timeline/` (#446): every row shape, with more to load. */
export const BOARD_TIMELINE_PAGE = {
  results: [
    { ...base, id: 1, kind: 'activity', event_type: 'comment_added', data: { event_type: 'comment_added', from_value: '', to_value: '' }, card },
    { ...base, id: 1, kind: 'move', event_type: 'move', data: { ...move, entry_unmet: [{ name: 'Budget' }] }, card: { ...card, id: null, title: 'NorthwindTradersRenewalSecurityQuestionnaireAndDataProcessingAddendum', deleted: true } },
    { ...base, id: 2, kind: 'move', event_type: 'archived', data: { ...move, movement_type: 'archived' }, card: { ...card, id: 900, title: 'Closed deal', archived: true } },
    { ...base, id: 3, kind: 'move', event_type: 'unarchived', data: { ...move, movement_type: 'unarchived' }, card },
  ],
  next_cursor: 'CURSOR',
}
