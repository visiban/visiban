import { SectionLabel } from "../../Page/parts";

/**
 * The Access tab's three rule cards (#3034, artboard 8). The copy follows the
 * owner's role rule rather than the artboard's "never lower it": on boards the
 * nearest role wins, so a direct role can lower an inherited one, but never
 * below an inherited admin role. `subgroupCount` counts every descendant, since
 * an inherited role reaches all of them, not only the direct children.
 */
export default function AccessRuleCards({ subgroupCount }: { subgroupCount: number }) {
  const cards = [
    {
      title: "How access works",
      body: <>Everyone in a parent group is in its subgroups. On boards, their <strong>effective role</strong> is the nearest one: a direct role here wins over an inherited role.</>,
    },
    {
      title: "Direct = custom",
      body: <>A <strong>direct</strong> role is set on this group. It can raise or lower what someone inherits, but never below an inherited admin role. Remove it and they fall back to inherited.</>,
    },
    {
      title: "Flows down",
      body: <>Direct roles here become <strong>inherited</strong> in all {subgroupCount} {subgroupCount === 1 ? "subgroup" : "subgroups"} below, at any depth. Subgroups only inherit by default; one becomes custom when someone has a direct role there that is higher than the role they inherit.</>,
    },
  ];
  return (
    <div className="flex gap-4 max-md:flex-col">
      {cards.map((c) => (
        <div key={c.title} className="flex-1 bg-surface border border-line rounded-lg p-3.5">
          <SectionLabel as="h3">{c.title}</SectionLabel>
          <p className="mt-2 text-sm text-fg-secondary">{c.body}</p>
        </div>
      ))}
    </div>
  );
}
