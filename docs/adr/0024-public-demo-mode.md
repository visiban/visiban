# ADR 0024: Public demo mode

| | |
|---|---|
| **Status** | Accepted. Tracking: #1034, #1179, #1180, #1199, #1206, #1907. |
| **Date** | not recorded |
| **Issues** | #1034, #1179, #1180, #1199, #1206, #1907 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

Settings and operation are in [Demo data](../administration/demo-data.md#hosted-demo-instance).

- **A deployment mode, not a role.** `POST /api/v1/boards/` and `POST /api/v1/groups/{id}/boards/` make any authenticated caller the ADMIN of the board they create, so a published credential of any role is one request from owning something. The middleware refuses by default, so a route added later stays refused until someone allows it.
- **No account lockout for the published login.** Anyone knows the password, so anyone could send five wrong ones and lock every visitor out, repeatably (`accounts.serializers.LoginSerializer` makes the exemption).
- **A whole-database reset.** Deleting boards leaves sessions and some tables behind (`BoardEvent.board_id` is deliberately not a foreign key), so a per-row reset would leak rows across resets.
- **No MCP and no tokens on the hosted demo.** Publishing a credential on a public site is a security decision the project chose not to make.
