import type { BoardRole, GroupMembership } from "../../../types";

const ROLE_RANK: Record<BoardRole, number> = { viewer: 1, collaborator: 2, member: 3, admin: 4 };

/** "raised" / "lowered" when a direct row differs from the role inherited from the nearest ancestor (#3034). */
export function directRoleChange(m: GroupMembership): "raised" | "lowered" | null {
  if (m.is_inherited || !m.inherited_role) return null;
  const own = ROLE_RANK[m.role];
  const inherited = ROLE_RANK[m.inherited_role];
  if (own > inherited) return "raised";
  if (own < inherited) return "lowered";
  return null;
}

/** The server's `detail` (for example the inherited-admin refusal), else `fallback`. */
export function roleChangeErrorText(err: unknown, fallback = "Failed to change member role. Please try again."): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } } | null)?.response?.data?.detail;
  return typeof detail === "string" && detail ? detail : fallback;
}
