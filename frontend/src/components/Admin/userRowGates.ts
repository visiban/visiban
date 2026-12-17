import type { AdminUser, User } from "../../types";

/**
 * Which account actions the admin Users page offers on a row. Shared by the row buttons, the
 * phone sheet and the bulk actions (#3185), so a bulk selection is judged exactly like a row.
 * These only decide what is offered: the server re-checks every guard on each request.
 */

// Not falsy: an actor whose status is unknown keeps the actions and gets the server's answer,
// because hiding one the server permits is the worse mistake.
export const isSuperuserOnlyRow = (u: AdminUser, actor: Pick<User, "is_superuser">) =>
  u.is_superuser && actor.is_superuser === false;

export const canToggleActive = (u: AdminUser, actor: Pick<User, "id" | "is_superuser">) =>
  u.id !== actor.id && !isSuperuserOnlyRow(u, actor);

// Demote is omitted on a superuser row: superuser status implies site admin and the API refuses
// to clear it, so the action is context-gated out.
export const canToggleAdmin = (u: AdminUser, actor: Pick<User, "id">) =>
  u.id !== actor.id && !(u.is_site_admin && u.is_superuser);

/** Why a row cannot be selected for a bulk action, or null when it can. */
export function bulkSelectRefusal(u: AdminUser, actor: Pick<User, "id" | "is_superuser">): string | null {
  if (canToggleActive(u, actor) || canToggleAdmin(u, actor)) return null;
  if (u.id === actor.id) return "You can't change your own account";
  return "Only a superuser can change this account";
}
