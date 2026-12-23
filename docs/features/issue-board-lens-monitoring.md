# Monitor the lens's outbound API calls

The usage report and log lines show what the lens asks of GitHub and GitLab.

**Why it matters:** you can see how close the instance is to a provider limit.

<a id="issue-board-lens-usage"></a>

## Monitoring outbound API usage

Site admins can read `GET /api/v1/admin/git-lens/usage/` to see the lens's outbound GitHub and GitLab calls, and why they have a hard upper bound. The usage report's fields may change while the lens is experimental.

**Why it matters:** the Issue Board Lens reads GitHub and GitLab on behalf of the people viewing a lens board. GitLab reads are anonymous unless the operator sets `GIT_LENS_GITLAB_TOKEN`, so by default they count against your **instance's** IP address and the rate limit gitlab.com applies to it ([details](issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token)). GitHub reads use each viewer's own token.

Two surfaces are available only while `GIT_LENS_ENABLED=true`:

- an admin-only **usage report**, served over the API, and
- one **structured log line** for every outbound GitHub/GitLab HTTP call.

### The usage report

Site admins can read `GET /api/v1/admin/git-lens/usage/`. From a shell, pass a [personal access token](personal-access-tokens.md) that carries the `admin` scope:

```bash
curl -H "Authorization: Token vbn_..." https://visiban.example.com/api/v1/admin/git-lens/usage/
```

The report has three parts:

| Section | What it tells you |
|---|---|
| `last_24h` / `current_hour` | For each provider: `outbound_calls` (total HTTP requests made to GitHub or GitLab), `outbound_by_kind` (the same calls broken down by what was read, `issues`, `branches`, `merge_requests` or `milestones`, and by outcome), and `board_requests` (how each lens board load was answered). |
| `hourly` | Outbound calls per provider for each of the last 24 hours, oldest first. |
| `bounds` | The fixed limits that cap the traffic (see [Why the traffic is bounded](#why-the-traffic-is-bounded)). |

#### Outbound call outcomes

| Outcome | Meaning |
|---|---|
| `ok` | The provider answered successfully. |
| `not_found` | The repository does not exist or is not public. |
| `auth_error` | The provider rejected the credential. A viewer's GitHub token may have expired. |
| `rate_limited` | The provider is throttling |
| `http_error` | Any other non-success response from the provider. |
| `network_error` | Timeout, DNS or connection failure. The provider was never reached. |

**Yes, but:**

- **`rate_limited`:** if this count rises steadily for `gitlab`, the instance's IP is at gitlab.com's anonymous limit.

#### Board request outcomes

`board_requests` shows how much of the viewing load the lens cache absorbed. Only the `fetched`, `error` and `error_stale` outcomes contacted the provider.

| Outcome | Meaning |
|---|---|
| `cache_fresh` | Served from cache. No provider call was made. |
| `cache_stale_locked` | Another request was already refreshing the same board, so the cached copy was served. |
| `budget_exhausted_stale` | The viewer hit their fetch limit, or the instance-wide GitLab ceiling was used up, so the cached copy was served. |
| `budget_exhausted_429` | The viewer hit their fetch limit, or the instance-wide GitLab ceiling was used up, and nothing was cached |
| `fetched` | Fresh data was fetched from the provider. |
| `error_stale` | The provider fetch failed, so the last good copy was served. |
| `error` | The provider fetch failed and nothing was cached, so the viewer saw an error. |

**Yes, but:**

- **`budget_exhausted_429`:** the request was refused with `429`. The count does not say which limit it was; the response's `detail` message does.

A healthy instance shows `cache_fresh` well ahead of `fetched`.

#### Retention and accuracy

The counters live in the Redis/Valkey cache as hourly buckets for 24 hours. They are **operational telemetry, not an audit log**: approximate, not attributed to users, and reset if the cache is flushed or restarted. For longer history, collect the log lines below with your normal log pipeline.

### The outbound log line

Every GitHub or GitLab HTTP request the lens makes writes one `INFO` line to the backend's standard output, on the logger `git_lens.outbound`:

```text
git_lens outbound provider=gitlab kind=issues outcome=ok status=200 duration_ms=184 repo=acme/backend
```

| Field | Meaning |
|---|---|
| `provider` | `github` or `gitlab` |
| `kind` | `issues`, `branches`, `merge_requests` or `milestones` |
| `outcome` | Same values as the outbound outcomes above |
| `status` | HTTP status code, or `-` when no response was received |
| `duration_ms` | Wall-clock time of the request |
| `repo` | The public repository slug a board admin configured |

The same fields are attached to the log record as `lens_provider`, `lens_kind`, `lens_outcome`, `lens_status`, `lens_duration_ms` and `lens_repo`, so a JSON log formatter can emit them as structured fields.

The line never contains a token, an `Authorization` header, the request URL, or query parameters. Filter values such as assignee usernames are never logged.

To quiet the line without affecting the usage report, set:

```bash
GIT_LENS_OUTBOUND_LOG_LEVEL=WARNING
```

The default is `INFO`. The logger has nothing to emit while `GIT_LENS_ENABLED` is off.

### Why the traffic is bounded

However many people view it or how they filter, the lens cannot generate unbounded upstream traffic. The report's `bounds` section shows the live limits:

| Limit | Default | Effect |
|---|---|---|
| Shared cache (`cache_soft_ttl_seconds`) | 60 s | One fetch per minute, shared by everyone viewing the same GitLab repository, pivot and filter |
| Calls per fetch (`max_outbound_calls_per_fetch`) | 9 | The most provider calls one fetch can make |
| Fetches per user per repository (`fetch_budget_per_user_repo`) | 12 per 5 min | Covers refreshes, pivots and new filter values alike. |
| Fetches per user across all repositories (`fetch_budget_per_user`) | 48 per 5 min | Stops one account from multiplying its budget by pointing boards at many repositories. |
| Calls per user (`max_outbound_calls_per_user_per_window`) | 432 per 5 min | The product of the two lines above: the most one account can cause, whatever it does. |
| GitLab fetches for the whole instance (`gitlab_instance_fetch_budget`) <span class="vb-version" title="Added in 1.3">1.3+</span> | off (`null`) | Set by `GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`, in token mode only: every user together gets at most this many GitLab fetches per 5 min. |

**Yes, but:**

- **Shared cache:** GitHub is cached per viewer.
- **Calls per fetch:**
    - The 9 are at most 3 issue pages (`max_issue_pages`, set by `GIT_LENS_MAX_PAGES`), 1 page of recently updated closed issues (read separately since 1.3 so closed issues don't use the open-issue budget), 2 branch pages, 2 merge-request pages and 1 milestone page (GitHub) or 1 project-visibility check (GitLab with an instance token; a fetch reads one provider, so the bound is the same).
    - Each extra issue page adds one call here and ten seconds to the fetch lock.

See [Refresh and rate limits](../api/git-lens.md#refresh-and-rate-limits) for how these limits behave from a viewer's point of view.
