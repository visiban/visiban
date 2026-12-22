import type { ComponentProps } from "react";
import ConnectionStatus from "../Common/ConnectionStatus";
import { useBoardLastEventAt } from "../../hooks/useBoardLastEvent";

/** The board's connection indicator: the one component that re-renders on every socket frame (#3375). */
export default function BoardConnectionStatus({ boardId, ...props }: { boardId: number } & Omit<ComponentProps<typeof ConnectionStatus>, "lastEventAt">) {
  return <ConnectionStatus {...props} lastEventAt={useBoardLastEventAt(boardId)} />;
}
