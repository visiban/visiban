/**
 * Person custom fields (#1392, ADR 0037). A person value is a user id as a
 * decimal string. It is resolved to a name only here, against the board's
 * effective roster (`BoardFull.members`), and shows "Former member" for anyone
 * who is not an active board person. The id and the email are never shown.
 */
import { userDisplayName } from "../types";
import type { BoardUser, EffectiveBoardMember } from "../types";

export const FORMER_MEMBER = "Former member";

/** The roles a person value may name. `site_admin` is all-content access only, not board membership. */
const PERSON_ROLES: ReadonlySet<string> = new Set(["admin", "member", "collaborator", "viewer"]);

export interface PeopleDirectory {
  /** The active board people, by user id as a decimal string. */
  byId: ReadonlyMap<string, BoardUser>;
  /** The reader, so the picker can list them first as "(you)". */
  currentUserId: number | null;
}

/** No directory: every id reads as "Former member". */
export const NO_PEOPLE: PeopleDirectory = { byId: new Map(), currentUserId: null };

/** `is_active` is absent on rows not read from `/full/`, which means "not read yet", not deactivated. */
export function isBoardPerson(member: Pick<EffectiveBoardMember, "role" | "is_active">): boolean {
  return PERSON_ROLES.has(member.role) && member.is_active !== false;
}

export function buildPeople(
  members: readonly EffectiveBoardMember[] | undefined,
  currentUserId: number | null = null,
): PeopleDirectory {
  const byId = new Map<string, BoardUser>();
  for (const m of members ?? []) if (isBoardPerson(m)) byId.set(String(m.user.id), m.user);
  return { byId, currentUserId };
}

/** A stored person value is a positive integer id. */
export function isPersonId(value: string): boolean {
  return /^[1-9]\d*$/.test(value);
}

/** The user a stored value names, or null for a former member or a missing directory. */
export function personFor(people: PeopleDirectory | undefined, value: string): BoardUser | null {
  return people?.byId.get(value) ?? null;
}

export function personName(people: PeopleDirectory | undefined, value: string): string {
  const user = personFor(people, value);
  return user ? userDisplayName(user) : FORMER_MEMBER;
}

/** The picker's people: the reader first, then by display name. */
export function pickerPeople(people: PeopleDirectory): BoardUser[] {
  return [...people.byId.values()].sort((a, b) =>
    Number(b.id === people.currentUserId) - Number(a.id === people.currentUserId)
    || userDisplayName(a).localeCompare(userDisplayName(b))
    || a.id - b.id);
}
