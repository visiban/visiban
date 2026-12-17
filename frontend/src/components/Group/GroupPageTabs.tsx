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
 * Access, History and Settings are admin views; underline style, scrolls, never wraps.
 */
export default function GroupPageTabs({ active }: { active: GroupPageTab }) {
  return (
    <nav aria-label="Group sections" className="flex border-b border-line overflow-x-auto">
      {TABS.map((t) => (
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
