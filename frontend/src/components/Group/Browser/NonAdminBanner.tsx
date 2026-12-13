import { Link } from "react-router-dom";
import { InfoIcon } from "../../Common/StatusIcons";

/**
 * Read-only notice for a viewer who administers no group: what is missing
 * and who to ask. "Who are my admins?" opens a group's page, whose members
 * list is readable by members, so no new endpoint is needed.
 */
export default function NonAdminBanner({ askGroupId }: { askGroupId: number | null }) {
  return (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 rounded-md bg-primary/[0.12] border border-line text-sm text-fg">
      <InfoIcon className="w-4 h-4 shrink-0 text-info" />
      <p className="flex-1 min-w-0">You can browse every group you belong to. Creating subgroups, placing boards and moving groups needs a group admin.</p>
      {askGroupId !== null && (
        <Link to={`/groups/${askGroupId}`} className="inline-flex items-center min-h-6 [@media(pointer:coarse)]:min-h-11 text-info-on-tint underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Who are my admins?</Link>
      )}
    </div>
  );
}
