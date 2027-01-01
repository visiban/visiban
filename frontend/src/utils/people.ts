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

/** Filter token for "the reader", stored as is so a saved filter or shared link means whoever opens it. */
export const PERSON_ME = "me";
/** Filter token for any stored value that names no active board person, so those are one row, not several. */
export const PERSON_FORMER = "former";

export function personTokenLabel(people: PeopleDirectory | undefined, pick: string): string {
  return pick === PERSON_ME ? "Me" : personName(people, pick);
}

/**
 * Whether a stored person value passes one filter token. With no directory or no
 * reader, "former" and "me" match nothing rather than everything; an unknown
 * token matches nothing.
 */
export function matchesPersonToken(people: PeopleDirectory | undefined, pick: string, value: string | undefined): boolean {
  if (!value) return false;
  if (pick === PERSON_ME) return people?.currentUserId != null && value === String(people.currentUserId);
  if (pick === PERSON_FORMER) return !!people && people.byId.size > 0 && isPersonId(value) && !people.byId.has(value);
  return value === pick;
}

/**
 * The rows a person filter offers: Me, the board's people by name, then "Former
 * member" when a loaded value names nobody (or it is already picked). A picked id
 * that no longer resolves stays listed so it can be removed.
 */
export function personFilterOptions(
  people: PeopleDirectory,
  stored: readonly string[],
  selected: readonly string[],
): { value: string; label: string }[] {
  const named = [...people.byId.entries()]
    .map(([value, user]) => ({ value, label: userDisplayName(user) }))
    .sort((a, b) => a.label.localeCompare(b.label) || Number(a.value) - Number(b.value));
  const former = selected.includes(PERSON_FORMER) || stored.some((v) => matchesPersonToken(people, PERSON_FORMER, v));
  const gone = selected.filter((t) => t !== PERSON_ME && t !== PERSON_FORMER && !people.byId.has(t));
  return [
    { value: PERSON_ME, label: "Me" },
    ...named,
    ...gone.map((value) => ({ value, label: FORMER_MEMBER })),
    ...(former ? [{ value: PERSON_FORMER, label: FORMER_MEMBER }] : []),
  ];
}
