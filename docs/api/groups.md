# Organize boards into groups and subgroups

Create a group with `POST /api/v1/groups/` and a `name`; list the groups you can reach with `GET /api/v1/groups/`.

```bash
curl -X POST -H "Authorization: Token $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Engineering"}' http://localhost:8000/api/v1/groups/
```

**Why it matters:** group access decides which boards a user sees, and the default member role no longer has any effect.

**By the numbers:** `GET /api/v1/groups/` is paginated: `?offset` defaults to `0`, `?page_size` defaults to `50` (max `200`). Subgroups nest at most 6 levels deep.

**Yes, but:** the list can include groups you have no access to, returned navigation-only with their fields withheld. See [Ancestor groups](group-crud.md#ancestor-groups-navigation-only).

**Go deeper:** [Members](group-members.md#members), [Boards](group-boards.md#boards), [Invite links](group-invites.md#invite-links), [Shared labels](group-crud.md#group-shared-labels), [Board defaults](group-crud.md#board-defaults), [Join](group-invites.md#join-public).

**The big picture:** groups organize boards into a hierarchy — subgroups, shared members, shared labels, and board defaults. Shared labels are copied onto boards created in the group. `allowed_priorities` is also copied but is deprecated and not enforced ([#1429](https://gitlab.com/visiban/visiban/-/issues/1429)), and the default member role is deprecated and has no effect ([#1430](https://gitlab.com/visiban/visiban/-/issues/1430)).

<a id="groups"></a>
<a id="get-apiv1groups"></a>
<a id="post-apiv1groups"></a>
<a id="get-apiv1groupsid"></a>
<a id="board-placement-can_place_boards"></a>
<a id="current-user-role-current_user_role"></a>
<a id="ancestor-groups-navigation-only"></a>
<a id="put-apiv1groupsid--patch-apiv1groupsid"></a>
<a id="put-apiv1groupsid-patch-apiv1groupsid"></a>
<a id="delete-apiv1groupsid"></a>
<a id="subgroups"></a>
<a id="get-apiv1groupsidsubgroups"></a>
<a id="get-apiv1groupsidsubgroupspaged"></a>
<a id="favorites"></a>
<a id="post-apiv1groupsidstar"></a>
<a id="delete-apiv1groupsidstar"></a>
<a id="get-apiv1groupsstarredtrue"></a>
<a id="board-defaults"></a>
<a id="patch-apiv1groupsidboard-defaults"></a>
<a id="group-shared-labels"></a>
<a id="get-apiv1groupsidlabels"></a>
<a id="get-apiv1groupsidlabelspaged"></a>
<a id="post-apiv1groupsidlabels"></a>
<a id="patch-apiv1groupsidlabelslabel_id"></a>
<a id="delete-apiv1groupsidlabelslabel_id"></a>
- [Create and configure groups](group-crud.md): Create, read, update and delete groups and subgroups, and set favorites, board defaults and shared labels.

<a id="get-apiv1groupsidmove-previewparentidtop"></a>
<a id="get-apiv1groupsidmove-previewpeopleparentidtopchangelostgainedrole_changedunchanged"></a>
<a id="post-apiv1groupsidmove"></a>
<a id="post-apiv1groupsidhealth-status"></a>
<a id="get-apiv1groupsidhealth-history"></a>
<a id="get-apiv1groupsidhistory"></a>
<a id="post-apiv1groupsidhistoryentry_idundo"></a>
- [Move groups and read their history](group-move-history.md): Move a group, undo a move, report its health, and read its history.

<a id="group-export"></a>
<a id="get-apiv1groupsidexport"></a>
<a id="group-import"></a>
<a id="post-apiv1groupsimport"></a>
- [Export and import groups](group-export-import.md): Export a group to a file and import it.

<a id="members"></a>
<a id="get-apiv1groupsidmembers"></a>
<a id="get-apiv1groupsidmemberspaged"></a>
<a id="patch-apiv1groupsidmembersuser_id"></a>
<a id="delete-apiv1groupsidmembersuser_id"></a>
<a id="transfer-ownership"></a>
<a id="post-apiv1groupsidtransfer-ownership"></a>
- [Manage group members and ownership](group-members.md): List, change and remove members, and transfer ownership.

<a id="boards"></a>
<a id="get-apiv1groupsidboards"></a>
<a id="get-apiv1groupsidboardspaged"></a>
<a id="post-apiv1groupsidboards"></a>
<a id="get-apiv1groupsiddescendant-boards"></a>
<a id="get-apiv1groupsiddescendant-boardspaged"></a>
- [List and create boards in a group](group-boards.md): List and create the boards in a group.

<a id="invite-links"></a>
<a id="get-apiv1groupsidinvite-links"></a>
<a id="get-apiv1groupsidinvite-linkspaged"></a>
<a id="post-apiv1groupsidinvite-links"></a>
<a id="post-apiv1groupsidinvite-linkssend"></a>
<a id="delete-apiv1groupsidinvite-linkslink_id"></a>
<a id="join-public"></a>
<a id="get-apiv1groupsjointoken"></a>
<a id="post-apiv1groupsjointoken"></a>
- [Invite people to a group](group-invites.md): Create, email and revoke invite links, and join with one.
