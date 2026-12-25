# Filter and refresh the Issue Board Lens

<span class="vb-version" title="Added in 1.2">1.2+</span>

Narrow the lens, show closed issues, refresh its data, and set the toolbar and view options.

**Why it matters:** the pivot answers your question only once it shows the right issues.

## Filtering the board

Click **Filters** in the Lens toolbar (or press <kbd>f</kbd>) to open the filter row.

A chevron at the right end of the row (**Hide filter bar**) closes it and returns focus to **Filters**; filters stay applied.

| Filter | Behavior |
|---|---|
| **State** | Show only open or only closed issues. |
| **Closed** | With **State: All**, how many closed issues to show *(new in 1.3)* |
| **Milestone** | Scope the board to one milestone |
| **Label** | Tick up to five labels |
| **Assignee** | Scope to a single person |
| **Title or number** | Narrows what is already on screen by issue title or `#number`. |

**Yes, but:**

- **Closed:**
    - The choices are **Hidden**, **Last 20**, **Last 50** (the default), **Last 100**, or **All**. See [Closed issues](#closed-issues).
    - The filter is hidden while a state filter is set.
- **Milestone:** type a title, pick one of the suggestions, or choose **(no milestone)** to see only issues that have not been assigned to one.
- **Label:** labels combine with **and**, so an issue must carry *every* ticked label to appear.
- **Assignee:** one at a time: GitHub and GitLab cannot filter by several assignees in one request.

State, milestone, label, and assignee are applied **at the provider**, before issues are fetched. On a large repository that matters: filtering to a milestone or label reaches issues beyond the [issue cap](issue-board-lens-operators.md#large-repositories), so a filtered board can show work an unfiltered one can't. The title/number box only narrows the issues already loaded.

## Closed issues

On a repository with a long history, closed issues used to fill the **Done** column and use up the issue cap, crowding out open work. Since 1.3 the lens loads **open issues first**, with the whole issue cap, and then the **50 most recently updated closed issues** on top. Closed issues never count against the cap for open ones.

Change the number with the **Closed** filter. **Hidden** shows open issues only. **All** makes open and closed issues share the cap.

When more closed issues exist than are shown, the provenance banner says so ("Showing up to 50 most recently updated closed issues"; "up to" because on GitHub pull requests count toward the limit and are then left out, so fewer issues can appear). With **Hidden** it says "Closed issues hidden". GitHub and GitLab don't report how many closed issues there are without extra requests, so the banner doesn't give a count.

"Most recently updated" is the closest order both providers offer: a closed issue that someone comments on moves back up the list.

The choice is stored in the page URL like the other filters, so it survives **Refresh**, a change of pivot, and a shared link. It counts as a filter on the **Filters** button when it isn't the default, and **Clear** resets it.

All filters are stored in the page URL, so you can copy and share a filtered board as a link. The **Filters** button shows how many are active; **Clear** removes them all.

!!! note
    Label and assignee suggestions are gathered from the issues loaded so far, so a label used only by issues beyond the cap may not be offered. You can still type a milestone or assignee not in the list — the filter is sent to the provider either way.

## Refreshing data

The lens doesn't poll. Click **Refresh** in the provenance banner above the board to fetch the latest issues.

A **Synced X ago** indicator below the toolbar shows when data was last fetched. Refresh is available to every board role, including viewers.

!!! tip
    Refresh after closing a sprint or milestone to update the board before your retrospective.

**Watch out:** to protect your provider's API rate limit, which everyone viewing the same repository shares, fetches are capped (for GitLab, see also [GitLab rate limits and the instance token](issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token)):

- **Refresh:** once every 30 seconds per person, per repository.
- **Pivots and filter changes too:** 12 fetches per five minutes.
- **Overall:** 48 fetches per five minutes across every repository you're viewing.
- **GitLab with an instance token:** if the operator sets an instance-wide ceiling (`GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`, see [Setting an instance token](issue-board-lens-operators.md#setting-an-instance-token-operators)), everyone on the instance shares that many GitLab fetches per five minutes.

Clicking Refresh inside the cooldown keeps showing the data you already have; the **Synced X ago** indicator won't advance.

## Toolbar and view options

> **Changed in 1.3**

The lens uses the same toolbar row as the board:

- The view tabs sit on the left, and the lens controls sit on the right: **Collapse**, **Filters**, the card-layout toggle and the **Columns** and **Swimlanes** pivot dropdowns.
- Switching between **Board** and **Lens** does not move the tabs.
- The row wraps onto a second line on a narrow screen instead of scrolling sideways, so every control stays reachable by mouse and keyboard.
- The **Filters** button carries the same icon as the board's **Filter** button.
- The Summary and Analytics tabs (and the History view, reached from the Activity drawer's **Full history** button, the **Board actions** menu, **H** or the command palette) use the same wrapping row as the Board and Lens tabs.

**Collapse and Expand.** The **Collapse** button reads **Expand** when the view is in the all-collapsed state, matching the board's **Collapse all** / **Expand all** pair in the **Lanes** menu, and **Collapse** otherwise.

It goes by that saved state, not by the lanes currently visible. So if a filter or a change of swimlane pivot leaves every visible swimlane collapsed, it can still read **Collapse**, and clicking it changes nothing you can see.

Screen readers announce "Collapsed all N lanes" or "Expanded all N lanes" after you use any of these, by mouse or keyboard:

- **Collapse all** / **Expand all** in the board's **Lanes** menu
- The lens **Collapse** / **Expand** button
- The lens **Hide all swimlanes** / **Show all swimlanes** menu items

Using the same action twice in a row announces the message again each time.

- **Compact layout** matches the board: cards flow as many per row as fit (each at least about 120 px wide) rather than shrinking, and the lens reuses your existing per-board card-layout preference.
- **Narrow screens:** nothing folds into a menu. At phone widths the controls drop to a second line and the page never scrolls sideways. <span class="vb-version" title="Added in 1.3">1.3+</span>
- **Shortcuts:** the lens picks up the board's keyboard shortcuts. <kbd>F</kbd> toggles the filter row, and <kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd> switches card layout (see [Keyboard shortcuts](keyboard-shortcuts.md)).

On the lens, **Compact** goes a step further than on the native board: it strips cards down to the essentials (issue number, state, multi-lane indicator, title) for an at-a-glance scan. This is separate from the board's admin-set [Card density](cards-display.md#card-density); the lens has no admin-controlled density, only this one per-user toggle.

The lens also gained the native board's other view comforts, both shareable via the URL:

- **Collapse** individual swimlanes (`?lens_collapsed=`).
- **Focus** a single lane (`?lens_focus=`).
