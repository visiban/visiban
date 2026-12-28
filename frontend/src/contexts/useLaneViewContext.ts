import { createContext, useContext } from "react";
import type { LaneViewApi } from "../hooks/useLaneView";

export const LaneViewContext = createContext<LaneViewApi | null>(null);

/** My view of the open board (#2705). Null where it is not offered: outside its provider, and on the shared demo account. */
export const useLaneViewContext = (): LaneViewApi | null => useContext(LaneViewContext);
