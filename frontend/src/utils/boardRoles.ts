import type { BoardOrSiteRole } from "../types";

/**
 * Who may do what on a card, by board role. The opened card (`CardDetail`) and the onboarding tour (#3183) both
 * read these, so the tour never points at a control the card does not draw. The server stays the authority.
 */
export function roleCanEditCards(role: BoardOrSiteRole | null | undefined): boolean {
  return role === "site_admin" || role === "admin" || role === "member";
}

/** Collaborators comment and upload but do not create or move cards. */
export function roleCanComment(role: BoardOrSiteRole | null | undefined): boolean {
  return roleCanEditCards(role) || role === "collaborator";
}
