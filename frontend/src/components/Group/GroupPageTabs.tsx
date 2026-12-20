import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";

export type GroupPageTab = "overview" | "access" | "history" | "settings";

const TABS: { id: GroupPageTab; label: string; search: string }[] = [
  { id: "overview", label: "Overview", search: "" },
  { id: "access", label: "Access", search: "?tab=access" },
  { id: "history", label: "History", search: "?tab=history" },
  { id: "settings", label: "Settings", search: "?tab=settings" },
];

/**
 * The group page's view links (#3034, #3032): Overview, Access, History and Settings, each a
 * `?tab=` URL so a view can be deep-linked. Shown to group admins only, since
 * Access, History and Settings are admin views. `navigationOnly` limits it to Overview and Settings.
 * Underline style; it scrolls and never wraps.
 */
export default function GroupPageTabs({ active, navigationOnly = false }: { active: GroupPageTab; navigationOnly?: boolean }) {
  // A navigation-only group withholds Access and History, so its strip offers only the views that open (#3270).
  const tabs = navigationOnly ? TABS.filter((t) => t.id === "overview" || t.id === "settings") : TABS;
  const navRef = useRef<HTMLElement>(null);
  // On a narrow phone the strip scrolls; keep the active tab whole inside it on load and on every
  // switch, including one made from outside the strip (Invite, Group settings, a deep link), #3229.
  // Only the strip scrolls: `scrollIntoView` would also scroll the page.
  useEffect(() => {
    const nav = navRef.current;
    const link = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !link) return;
    const box = nav.getBoundingClientRect();
    const tab = link.getBoundingClientRect();
    if (tab.left < box.left) nav.scrollLeft -= box.left - tab.left;
    else if (tab.right > box.right) nav.scrollLeft += tab.right - box.right;
  }, [active]);
  return (
    <nav ref={navRef} data-page-tabs aria-label="Group sections" className="flex border-b border-line overflow-x-auto">
      {tabs.map((t) => (
        <Link
          key={t.id}
          to={{ search: t.search }}
          aria-current={active === t.id ? "page" : undefined}
          className={`shrink-0 whitespace-nowrap px-3.5 py-2 max-sm:min-h-11 max-sm:inline-flex max-sm:items-center text-sm font-medium -mb-px border-b-2 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${
            active === t.id ? "text-fg border-primary-emphasis" : "text-fg-secondary border-transparent hover:text-fg"
          }`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
