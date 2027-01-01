import type { BoardRole, GroupMembership } from "../../../types";

const ROLE_RANK: Record<BoardRole, number> = { viewer: 1, collaborator: 2, member: 3, admin: 4 };

/** "raised" / "below" when a direct row's stored role is above or below the highest inherited role (#3034). */
export function directRoleChange(m: GroupMembership): "raised" | "below" | null {
  if (m.is_inherited || !m.inherited_role) return null;
  const own = ROLE_RANK[m.role];
  const inherited = ROLE_RANK[m.inherited_role];
  if (own > inherited) return "raised";
  if (own < inherited) return "below";
  return null;
}

/** The role in effect: the higher of the row's own role and the inherited one. A direct role never lowers it. */
export function effectiveGroupRole(m: GroupMembership): BoardRole {
  return directRoleChange(m) === "below" && m.inherited_role ? m.inherited_role : m.role;
}

/**
 * The parent group that makes this person an admin here, when their own row does not (#3712). Its name
 * is known on an inherited row only; a lower direct row reads "a parent group".
 * Null for a direct admin and for anyone who is not an admin.
 */
export function inheritedAdminGroup(m: GroupMembership): string | null {
  if (effectiveGroupRole(m) !== "admin") return null;
  if (m.is_inherited) return m.inherited_from ?? "a parent group";
  return m.role === "admin" ? null : "a parent group";
}

/** The server's `detail` (for example the inherited-admin refusal), else `fallback`. */
export function roleChangeErrorText(err: unknown, fallback = "Failed to change member role. Please try again."): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } } | null)?.response?.data?.detail;
  return typeof detail === "string" && detail ? detail : fallback;
}
