import { createContext } from "react";

/**
 * #3122 — the board header row (the app header on a board page) holds everything that acts on this board for
 * everyone: Live, Activity and Board actions ⋮. The header is drawn by the page (App's BoardPage, through
 * Navbar), the controls by BoardView, which owns their state (the socket, the drawer, the menus). The page puts
 * an empty slot element in the header and shares it here; BoardView portals the controls into it on a desktop.
 * `null` (no page header, as in a unit test that renders BoardView alone) keeps them in the toolbar row.
 */
export const BoardHeaderSlotContext = createContext<HTMLElement | null>(null);

/**
 * #3126 — on a phone the header is two lines, and Live and Activity sit on line 2 around Notifications, so the page
 * gives each its own slot (Board actions ⋮ stays in the main slot, at the end of line 1). Portaling into slots
 * placed in drawn order keeps the DOM order equal to the Tab order, with no CSS `order`. Both `null` on a desktop.
 */
export const BoardHeaderPhoneSlotsContext = createContext<{ live: HTMLElement | null; activity: HTMLElement | null }>({ live: null, activity: null });
