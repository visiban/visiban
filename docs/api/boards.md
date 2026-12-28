# Create and manage boards over the API

Create a board with `POST /api/v1/boards/` and a `name`; it answers `201`. Most other board calls use the returned board id.

```bash
curl -X POST -H "Authorization: Token $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Sales Pipeline"}' http://localhost:8000/api/v1/boards/
```

Omit `template` for the `simple_kanban` layout; omit `swimlane_name` for no swimlane. List boards with `GET /api/v1/boards/`.

**Why it matters:** columns, swimlanes, labels, membership, and sharing all enforce board roles, so check the role a call needs before you script it.

Everything you do with a board short of the cards inside it (see [Cards API](cards.md)).

## Find your task

<a id="boards"></a>
<a id="get-apiv1boards"></a>
<a id="post-apiv1boards"></a>
<a id="get-apiv1boardsid"></a>
<a id="get-apiv1boardsidfull"></a>
<a id="post-apiv1boardsidstar"></a>
<a id="delete-apiv1boardsidstar"></a>
<a id="get-apiv1boardsstarredtrue"></a>
<a id="example-cards"></a>
<a id="post-apiv1boardsidclear-example-cards"></a>
<a id="sample-boards"></a>
<a id="get-apiv1boardssamples"></a>
<a id="get-apiv1boardssamplesid"></a>
[Create and read boards over the API](board-crud.md): list, create, retrieve and star boards, load the full board, add and clear example cards, and start from a sample.

<a id="put-apiv1boardsid-patch-apiv1boardsid"></a>
<a id="card-sections-since-13"></a>
<a id="delete-apiv1boardsid"></a>
<a id="post-apiv1boardsidmove-group"></a>
<a id="color-values"></a>
<a id="allow_assignee_override-since-13-1923"></a>
[Change, move and delete boards over the API](board-settings.md): update or delete a board, move it to another group, and set colors and the assignee override.

<a id="get-apiv1boardsidevents"></a>
<a id="post-apiv1boardsidhealth-status"></a>
<a id="post-apiv1boardsidhealth-recompute"></a>
<a id="get-apiv1boardsidsetting-changes"></a>
<a id="get-apiv1boardsidhealth-history"></a>
[Board events and health over the API](board-health-events.md): read the change feed and setting changes, and set, recompute or read the history of board health.

<a id="templates"></a>
<a id="get-apiv1boardstemplates"></a>
[Board templates over the API](board-templates.md): list the [templates](board-templates.md#templates) a new board can start from.

<a id="get-apiv1boardsidsummary"></a>
<a id="extension-panel-payload"></a>
<a id="panel-visibility-by-role"></a>
<a id="get-apiv1boardsidanalytics"></a>
<a id="get-apiv1boardsidmovements"></a>
[Board summary, analytics and movements](board-analytics.md): read the summary, analytics panels and card movement history.

<a id="flow-metrics"></a>
<a id="get-apiv1boardsidmetricscycle-time"></a>
<a id="get-apiv1boardsidmetricsthroughput"></a>
<a id="get-apiv1boardsidmetricsswimlanes"></a>
<a id="get-apiv1boardsidmetricscumulative-flow"></a>
<a id="get-apiv1boardsidmetricswip-age"></a>
<a id="get-apiv1boardsidmetricsdwell"></a>
<a id="get-apiv1boardsidmetricsblocked"></a>
<a id="get-apiv1boardsidmetricsattention"></a>
<a id="get-apiv1boardsidmetricsoverview"></a>
<a id="get-apiv1boardsidmetricsparents"></a>
<a id="flow-metric-parent-filter"></a>
<a id="flow-metric-limit"></a>
<a id="flow-metric-breakdowns"></a>
<a id="flow-metric-day-cards"></a>
<a id="flow-metric-overview-budget"></a>
[Board flow metrics over the API](board-flow-metrics.md): chart cycle time, throughput, cumulative flow, age, dwell, blocked time and attention.

<a id="saved-filters"></a>
<a id="get-apiv1boardsidsaved-filters"></a>
<a id="post-apiv1boardsidsaved-filters"></a>
<a id="state_json-shape"></a>
<a id="delete-apiv1boardsidsaved-filtersfilter_id"></a>
[Saved filters over the API](board-saved-filters.md): list, save and delete your own private, named board filters.

[Your own swimlane order over the API](board-lane-view.md): save an order of the swimlanes that only you see, and count the members who use one.

<a id="export-import"></a>
<a id="get-apiv1boardsidexport"></a>
<a id="get-apiv1boardsidexport-history"></a>
<a id="post-apiv1boardsidpreview"></a>
<a id="get-apiv1boardsidpreview-history"></a>
[Export boards over the API](board-export.md): [export a board](board-export.md#export-import) as CSV, read export history, and use Preview as a member.

<a id="get-apiv1boardsidexportformatjson"></a>
<a id="get-apiv1boardsidexportformatzip"></a>
<a id="formatzipestimatetrue"></a>
<a id="board-members-in-the-json-export"></a>
[Export boards as JSON or ZIP over the API](board-export-json.md): download a board as JSON or ZIP to back it up or import it again.

<a id="post-apiv1boardsimport"></a>
<a id="import-with-files-since-13"></a>
<a id="default-board-name"></a>
<a id="import-options"></a>
<a id="date-shifting"></a>
<a id="custom-fields-on-import"></a>
<a id="custom-fields-in-a-csv-import"></a>
<a id="import-summary"></a>
<a id="import-error-codes"></a>
<a id="csv-cell-limits"></a>
[Import boards over the API](board-import.md): create a board from a JSON, ZIP or CSV file and read what was skipped.

<a id="post-apiv1boardsimporttrello"></a>
<a id="member-matching"></a>
[Import Trello boards over the API](board-import-trello.md): create a board from a Trello export and match its members.

<a id="members"></a>
<a id="post-apiv1boardsidmembers"></a>
<a id="delete-apiv1boardsidmembersuser_id"></a>
<a id="board-invites"></a>
<a id="get-apiv1boardsidinvite-links"></a>
<a id="post-apiv1boardsidinvite-links"></a>
<a id="post-apiv1boardsidinvite-linkssend"></a>
<a id="delete-apiv1boardsidinvite-linkslink_id"></a>
<a id="get-apiv1boardsjointoken"></a>
<a id="post-apiv1boardsjointoken"></a>
<a id="board-sharing"></a>
<a id="post-apiv1boardsidshare"></a>
<a id="delete-apiv1boardsidshare"></a>
<a id="public-share-endpoint"></a>
<a id="get-apisharetoken"></a>
[Board members, invites and sharing](board-members.md): add and remove members, send [invite links](board-members.md#board-invites) and [share a board](board-members.md#board-sharing) by public link.

<a id="columns"></a>
<a id="get-apiv1boardsidcolumns"></a>
<a id="get-apiv1boardsidcolumnscol_id"></a>
<a id="post-apiv1boardsidcolumns"></a>
<a id="put-apiv1boardsidcolumnscol_id-patch-apiv1boardsidcolumnscol_id"></a>
<a id="column-staleness-since-13"></a>
<a id="column-policy-since-13"></a>
<a id="delete-apiv1boardsidcolumnscol_id"></a>
<a id="post-apiv1boardsidcolumnsreorder"></a>
<a id="put-apiv1boardsidcolumnscol_identry-requirements-since-13-1923"></a>
<a id="post-apiv1boardsidcolumnscol_identry-requirements-preview-since-13-2649"></a>
<a id="weight-limits-since-13"></a>
<a id="get-apiv1boardsidweight-limits"></a>
<a id="post-apiv1boardsidweight-limits"></a>
<a id="always_show_column_rules-since-13-3174"></a>
[Board columns over the API](board-columns.md): manage [columns](board-columns.md#columns), entry requirements, weight limits and the column rules lock.

<a id="swimlanes"></a>
<a id="get-apiv1boardsidswimlanes"></a>
<a id="get-apiv1boardsidswimlanesswimlane_id"></a>
<a id="post-apiv1boardsidswimlanes"></a>
<a id="post-apiv1boardsboard_idswimlanesidhealth-status"></a>
<a id="get-apiv1boardsboard_idswimlanesidhealth-history"></a>
<a id="put-apiv1boardsidswimlanesswimlane_id-patch-apiv1boardsidswimlanesswimlane_id"></a>
<a id="swimlane-limits-since-13"></a>
<a id="delete-apiv1boardsidswimlanesswimlane_id"></a>
<a id="patch-apiv1boardsidswimlanesswimlane_idset-collapsed"></a>
<a id="post-apiv1boardsidswimlanesreorder"></a>
<a id="swimlane-custom-fields-since-12"></a>
<a id="band-visibility-since-13"></a>
<a id="thresholds-on-admin-only-fields-since-13"></a>
<a id="get-apiv1boardsidswimlane-custom-fields"></a>
<a id="get-apiv1boardsidswimlane-custom-fieldsfield_id"></a>
<a id="post-apiv1boardsidswimlane-custom-fields"></a>
<a id="patch-apiv1boardsidswimlane-custom-fieldsfield_id-put-apiv1boardsidswimlane-custom-fieldsfield_id"></a>
<a id="delete-apiv1boardsidswimlane-custom-fieldsfield_id"></a>
<a id="post-apiv1boardsidswimlane-custom-fieldsreorder"></a>
[Board swimlanes over the API](board-swimlanes.md): manage swimlanes, their health, limits and swimlane custom fields.

<a id="labels"></a>
<a id="get-apiv1boardsidlabels"></a>
<a id="get-apiv1boardsidlabelslabel_id"></a>
<a id="post-apiv1boardsidlabels"></a>
<a id="put-apiv1boardsidlabelslabel_id-patch-apiv1boardsidlabelslabel_id"></a>
<a id="delete-apiv1boardsidlabelslabel_id"></a>
<a id="custom-fields-since-12"></a>
<a id="url-fields"></a>
<a id="multi-select-fields"></a>
<a id="number-formatting"></a>
<a id="number-format-presets-since-13"></a>
<a id="threshold-marking"></a>
<a id="choice-colors"></a>
<a id="get-apiv1boardsidcustom-fields"></a>
<a id="get-apiv1boardsidcustom-fieldsfield_id"></a>
<a id="post-apiv1boardsidcustom-fields"></a>
<a id="patch-apiv1boardsidcustom-fieldsfield_id-put-apiv1boardsidcustom-fieldsfield_id"></a>
<a id="delete-apiv1boardsidcustom-fieldsfield_id"></a>
<a id="post-apiv1boardsidcustom-fieldsreorder"></a>
<a id="field-sets-since-13"></a>
<a id="get-apiv1boardsidfield-sets"></a>
<a id="post-apiv1boardsidfield-sets"></a>
<a id="get-patch-put-delete-apiv1boardsidfield-setsset_id"></a>
<a id="post-apiv1boardsidfield-setsreorder"></a>
<a id="post-apiv1boardsidfield-setscopy"></a>
<a id="export-and-import"></a>
[Board labels and custom fields](board-custom-fields.md): manage [labels](board-custom-fields.md#labels), custom fields and field sets.

<a id="get-apiv1boardsidrelations"></a>
[Card relations over the API](card-relations.md#get-apiv1boardsidrelations-since-13): read every relation between a board's live cards in one call.

<a id="get-apiv1boardsiddimension-matrix"></a>
[Dimension matrix over the API](board-dimension-matrix.md): read the dimension values of each live card on a board.

<a id="computed-values-since-13"></a>
<a id="get-apiv1boardsidcomputed-values"></a>
<a id="get-apiv1boardsidcomputed-valuesvalue_id"></a>
<a id="post-apiv1boardsidcomputed-values"></a>
<a id="patch-apiv1boardsidcomputed-valuesvalue_id-put-apiv1boardsidcomputed-valuesvalue_id"></a>
<a id="delete-apiv1boardsidcomputed-valuesvalue_id"></a>
<a id="post-apiv1boardsidcomputed-valuesreorder"></a>
<a id="get-apiv1boardsidcomputed-valuesresults"></a>
[Computed values over the API](board-computed-values.md): define computed values and read their results.

<a id="parent-boards-since-13"></a>
<a id="get-apiv1boardsidparent-boards"></a>
<a id="get-apiv1boardsflows"></a>
<a id="get-apiv1boardsattention-counts"></a>
<a id="children-mode-since-13"></a>
<a id="get-apiv1boardsidchildren-view"></a>
<a id="children-setting-blockers-since-13"></a>
<a id="default-child-board-options-since-13"></a>
<a id="delete-impact-since-13"></a>
[Parent boards and children view](board-parents.md): read parent boards, flows, attention counts and the [children view](board-parents.md#children-mode-since-13), and check child settings and delete impact.
