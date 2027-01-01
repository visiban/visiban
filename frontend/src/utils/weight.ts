/** What a card's weight adds to a total: never below 0 (#3673). Rows stored before
 *  negative weights were refused keep their value and count as 0. The backend
 *  twin is `counted_weight` in `boards/services/cards.py`. */
export function countedWeight(weight: number): number {
  return Math.max(weight, 0);
}

export function sumWeight(cards: readonly { weight: number }[]): number {
  return cards.reduce((sum, c) => sum + countedWeight(c.weight), 0);
}
