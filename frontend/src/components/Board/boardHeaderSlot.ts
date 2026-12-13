import { createContext } from "react";

/**
 * #3122 — the board header row (the app header on a board page) holds everything that acts on this board for
 * everyone: Live, Activity and Board actions ⋮. The header is drawn by the page (App's BoardPage, through
 * Navbar), the controls by BoardView, which owns their state (the socket, the drawer, the menus). The page puts
 * an empty slot element in the header and shares it here; BoardView portals the controls into it on a desktop.
 * `null` (no page header, as in a unit test that renders BoardView alone) keeps them in the toolbar row.
 */
export const BoardHeaderSlotContext = createContext<HTMLElement | null>(null);
