# ADR 0029: Invite links carry limited authority

| | |
|---|---|
| **Status** | Accepted |
| **Date** | not recorded |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**Decision:** no new invite grants `admin`, every group invite expires, and only a site admin's emailed invite creates an account on an invite-only instance.

**Why:**

- A shareable link works for anyone who holds it, wherever it ends up being pasted. An `admin` link would make that person an admin of every board in the group and its subgroups, and a link with no expiry would live forever.
- A forwarded or misdirected email carries the same risk, so emailed invites can't grant `admin` either.
- Admitting new people to an invite-only instance stays a site-admin decision, because any user can create a group and become its admin.

**Yes, but:** making someone an admin takes a second step, a role change after they join. See [Invite people with a link](../features/group-invites.md).
