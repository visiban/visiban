import { memo, useCallback, useRef, type ComponentProps } from "react";
import type { Card } from "../../types";
import CardItem from "./CardItem";

interface Props extends Omit<ComponentProps<typeof CardItem>, "onClick" | "onSelect"> {
  /** One callback for every card on the board; it is handed the card. */
  onCardClick: (card: Card, opts?: { peek?: boolean }) => void;
  /** Same, for the selection checkbox. Omit it and the card has no checkbox. */
  onToggleSelection?: (cardId: number) => void;
}

/**
 * A `CardItem` bound to its card (#3371). `CardItem`'s memo compares `onClick` and `onSelect` by
 * identity, so an inline `() => onCardClick(card)` in a list makes it miss on every render of the
 * list. Lists on the board render this instead and pass the board's own stable callbacks.
 *
 * The callbacks read the card from a ref, not a closure: `CardItem` skips a card whose content is
 * unchanged, and a click must still hand over the current object.
 */
const BoardCardItem = memo(function BoardCardItem({ onCardClick, onToggleSelection, ...props }: Props) {
  const latestCard = useRef(props.card);
  latestCard.current = props.card;
  const onClick = useCallback((opts?: { peek?: boolean }) => onCardClick(latestCard.current, opts), [onCardClick]);
  const onSelect = useCallback(() => onToggleSelection?.(latestCard.current.id), [onToggleSelection]);
  return <CardItem {...props} onClick={onClick} onSelect={onToggleSelection ? onSelect : undefined} />;
});

export default BoardCardItem;
