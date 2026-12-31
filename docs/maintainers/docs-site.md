# Docs Site

docs.visiban.com is built with [Astro](https://astro.build) and [Starlight](https://starlight.astro.build) from `docs-site/`, and published by GitLab Pages. It replaced mkdocs-material and mike in 1.3 (#2019). This page is the runbook: how it is built, how a release cuts a version, and how to recover when that fails.

## What serves what

| URL | Serves | Built from |
|---|---|---|
| `/` | The newest GA release | Its archived snapshot, `docs-site/src/content/docs/<slug>/` |
| `/vX.Y/` | That release, at a stable address | `docs-site/src/content/docs/vX.Y/` |
| `/next/` | Unreleased docs from `main` | `docs/` |
| `/latest/*` | Permanent redirect to `/*` | `docs-site/public/_redirects` |

Every page has one version dropdown, next to the theme select: **next (development)**, **vX.Y (latest)**, then each version in `docs-site/docs-versions.mjs`. Each entry opens the same page in that version. When it has no such page, it opens where the page lived then (`elsewhere` in `version-menu.mjs`), else the section index, else the version's home page.

- Add to `elsewhere` when you split or rename a page.
- `/next/` is a separate build, so `starlight-versions`' own dropdown cannot list it. `docs-site/src/components/VersionSelect.astro` replaces it, from `docs-site/scripts/version-menu.mjs`.
- Every `/next/` page also carries a banner saying it documents unreleased changes, with a link to the latest release.
- The build logs a `starlight-versions` warning that a `<ThemeSelect>` override is already defined; that is this dropdown, and is expected.

Every other URL mike published (all 22 full-version directories, such as `/v1.2.0/` and `/v1.1.0-rc.2/`, `/v1.0.0/` and the `v1.0.0-rc.N` directories) redirects to the matching version in `docs-site/public/_redirects`, keeping the rest of the path. `v1.0` is backfilled like `v1.1` and `v1.2` (#2758, reversing #2019's redirect-only call). Each snapshot is `docs/` at its release tag (#2791); pages that only mike's later deploys had redirect from `_redirects`.

**Where to write:**

- **New and changed docs go in `docs/`,** as before. The build converts them; see `docs-site/scripts/mkdocs-convert.mjs` for the syntax it understands. `!!!` admonitions, `=== "Tab"` blocks, relative `.md` links and `#anchor` links keep working.
- **A new page needs a sidebar entry** in `docs-site/sidebar.mjs`, or a place on its [`unpublished` list](#unpublished-pages). `npm run check:sidebar` fails on a page that has neither or both, or is listed twice.
- **Pick the sidebar group by the reader's task, not the `docs/` directory.** The groups are:

    - **Start here** (home, why Visiban)
    - **Get started** (install and first boot)
    - **Use Visiban** (day-to-day features, in the subgroups Boards & cards, Flow & rules, Teams & access, and Notifications & live updates)
    - **Integrate** (tokens, webhooks, MCP, card links, the API reference)
    - **Run Visiban** (Configure, Operate, and Secure, for operators)
    - **How it works** (architecture)
    - **Contributing**, which comes last

    A page stays where its reader works, so `features/feature-toggles` sits under Run Visiban, and `features/webhooks` and `features/card-links` sit under Integrate. A new feature page goes in the matching Use Visiban subgroup.
- **A fix to the released docs goes in the snapshot,** `docs-site/src/content/docs/vX.Y/`. Every `main` pipeline rebuilds and republishes `/` and `/vX.Y/` from it, so the fix is live once it merges. Fix `docs/` too if `main` has the same problem.

## Unpublished pages

`unpublished` in `docs-site/sidebar.mjs` lists the pages that stay in `docs/` but are left out of the site. They still render on GitLab, so nothing that names their path has to change.

**A page belongs on the list** when only maintainers or the development harness read it: CI gate internals, runbooks, process records, and design specs. A page stays published when an operator or an outside contributor needs it. The contributor pages are in the sidebar's **Contributing** group.

- An entry is a `docs/` path without `.md`. It covers that page and everything under the directory of the same name.
- The converter turns a link from a published page into a GitLab file link, so keep writing relative links in `docs/`.
- When an unpublished or newly unpublished page moves, add its old path to `movedFrom` in `sidebar.mjs`, so that the checks still treat that path as left out.
- A version cut leaves the pages out too. `v1.0` and `v1.1` keep them (`KEEPS_UNPUBLISHED`), as published.

**To unpublish a page:**

1. Add it to `unpublished` and remove its sidebar entry.
2. Add three rules to `docs-site/public/_redirects`, for `/next/<page>/`, `/<page>/` and `/v1.2/<page>/`, each to the file on GitLab. Repoint any older rule that targets it. `npm run test:versions` fails on a missing rule.
3. Search for `docs.visiban.com` links to the page and point them at GitLab.
4. If an archived snapshot from `v1.2` on holds the page, delete it there and from `src/content/versions/<slug>.json`, and relink what pointed at it. `npm run check:links` finds what you missed.

## Build and preview locally

Node 22.12 or later:

```bash
cd docs-site
npm ci
npm run build      # both builds, assembled in dist/
npm run check      # every check CI runs on the build
npm run dev        # /next/ only, at http://localhost:4321/next/
```

`npm run build` runs `scripts/build-site.mjs`. It stages each build's content in `.stage/<target>/` and builds it into `dist-<target>/`, then assembles `dist/`, with `/next/` inside it.

## Cutting a version at release

`scripts/release.sh` does this for every GA minor (`vX.Y.0`), before the release commit:

```bash
cd docs-site && npm ci && npm run cut -- v1.3 v1.3.0
```

The cut:

1. Converts `docs/` into `src/content/docs/v1.3/`.
2. Records `sidebar.mjs` as `src/content/versions/v1.3.json`.
3. Adds `v1.3` at the top of `docs-versions.mjs`.

From the next deploy on, `/` serves 1.3 and `/v1.2/` keeps serving 1.2. Review the snapshot as generated output in the release MR. Pre-releases and patch releases don't cut a version.

A version is always its tag's `docs/`. The cut runs before the tag exists and refuses to run once it does, and it refuses a page that marks a later release (the forms are listed under [Checks](#checks)). `check:archive` also holds `docs/` to the release after the newest listed one, so such a line fails its MR rather than the release.

### When a cut fails

The cut writes into a temporary directory and renames it into place only when every page is written. So a failed cut leaves the tree as it was, with no partial `v1.3/` and no `docs-versions.mjs` entry. Fix the cause, which `npm run check:mdx` usually names, and rerun the same command.

If a partial state does reach a branch anyway, such as a `docs-versions.mjs` entry without its snapshot, the build fails loudly. It names the missing directory or JSON file and doesn't publish a half-cut version. To recover:

```bash
cd docs-site
rm -rf src/content/docs/v1.3 src/content/versions/v1.3.json
git checkout -- docs-versions.mjs
npm run cut -- v1.3 v1.3.0
```

`--replace` rebuilds an existing snapshot from `docs/`. Use it only on the release branch, before the tag, because it overwrites any fixes made to that snapshot.

## Rebuilding a snapshot from its tag

After the tag exists, rebuild from the tag, never from a later commit:

```bash
cd docs-site
node scripts/snapshot-from-tag.mjs v1.2.0 v1.2 --replace
npm run build && npm run check
```

This drops fixes made to the snapshot since the cut, so carry them over from the diff. They include:

- the small-screen notes (#2792)
- three links that were already broken at `v1.0.0`
- the `v1.1` release banner, which the `v1.1.0` tag still had at its release-candidate value (rc.3)
- the `v1.0` and `v1.1` `APP_VERSION` pins, which the tags wrote without the `v` that image tags carry (`1.0.0`, `1.1.0`)

### After a patch on an older line

A patch cut from a `release/X.Y` branch doesn't publish its docs once a higher release tag exists, pre-releases included. `main` has to carry them. On a new branch from `main`, after the patch is tagged:

```bash
scripts/release.sh --line 1.3 --docs
```

It rebuilds the `v1.3` snapshot from the patch tag, sets that tag in `docs-versions.mjs`, and adds the patch's dated section to `CHANGELOG.md`. It also writes the commit of `main` that the patch was judged against to `scripts/patch-records.json`, and stops before changing anything when it doesn't know that commit; pass it with `--judged <SHA>` ([what it is for](known-ci-failures.md#what-a-patch-was-judged-against)). It then checks that the snapshot's home page, install page and image pins name the patch, and leaves everything uncommitted for review. It prints the lines that the rebuild removed from the snapshot, so that a hand edit among them can be carried over, and the links in the new `CHANGELOG.md` section whose page or anchor is not on `main`. Run `npm run build && npm run check`, and merge the result before the next pre-release tag.

A page that the old snapshot had and the new one lacks needs a rule in `docs-site/public/_redirects`.

## Checks

Two jobs run on every MR that touches `docs/`, `docs-site/` or `.gitlab-ci.yml`, and on `main`. `docs-site-test` runs `npm test`. `docs-build` builds the site, then runs the `npm run check` suite on it.

`docs-build` and `pages` also run when a repo file the docs link to changes; `docs-build-paths` in `.gitlab-ci.yml` lists them.

The `npm run check` suite:

- **`npm run check:archive`:** an archived version describes only its release. It fails on a page that did not exist under `docs/` at the version's tag, and on a newer version marker. It needs the tags (`git fetch --tags origin`).

    In `v1.2`, the markers are:

    - "new in", "added in", "changed in", "introduced in" or "since" 1.3 (also "since version 1.3")
    - "from Visiban 1.3"
    - `1.3+` after `(`, `>`, `*`, `_`, `|`, a comma, a semicolon, "in", "from", "Visiban" or at the start of a line
    - an italic or bold parenthesis that opens with 1.3, such as `(*1.3*)` or `*(1.3, ...)*`
    - a heading that contains `(1.3)` or `(1.3, ...)`

    It does not catch other mentions, such as "before 1.3", "in 1.3" or "(1.3)" in running text, so review the snapshot for those. Nor does it catch `- 1.3+ only` or `> 1.3+ only` (a list item or a blockquote), `*(1.3 and later)*` or `(*1.3 only*)`.

    In the other direction, another product's one-digit 1.x minor written as a badge (Helm, then a comma, then `1.9+`) or a "## TLS (1.3)" heading (even inside a code fence) is flagged. There is no exemption mechanism, so the author rewords it. A `1.10+` or later badge is caught only after `(`, `>`, `**` or "Visiban", so that requirements such as "Kubernetes | 1.25+" pass.

    It applies the same marker rule to `docs/`, for the release after the one being written.
- **`npm run check:mdx`:** every page parses as MDX, the way a version cut parses it.
- **`npm run check:links`:** every internal link and `#anchor` in the built site resolves, and so does every GitLab file link into this repo at `main` or at a tag. `astro build` doesn't check any of this itself.

    - External links are not checked here. See the scheduled check below.
    - A link written in a page may not rely on `_redirects`.
    - A dead `main` link on a release page (`/vX.Y/` or its root copy) is only a warning. The snapshot can't be fixed after a rename.
    - When a page links a new repo file outside `docs/` at `main`, add its path to `docs-build`'s `changes:` list in `.gitlab-ci.yml`. A rename then runs the check in its own MR.
    - Anchors that outside links still name are listed in `scripts/legacy-anchors.mjs`.

- **`npm run check:external-links`:** every external link written in `docs/` answers. It is not part of `npm run check`. The `docs-external-links` job runs it on the [Nightly schedule](../development/ci-gates-schedules.md) only, with `allow_failure`, so another site going down never blocks a merge request. It fails on a 404, a 410 or a host that does not resolve; a 401, 403, 429, 5xx or timeout is printed as unverified and passes. It skips this project's issue and merge request links, which GitLab rate-limits.
- **`npm run check:seo`:** every page has its own description, `/vX.Y/` pages of the newest release are canonical at the root, older releases are `noindex`, and the sitemap lists no `/vX.Y/` page. `scripts/build-site.mjs` sets all of it from `scripts/seo.mjs`, so snapshots need no edits. `/next/` pages are neither: each is canonical at itself and stays indexable, but the sitemap `robots.txt` names does not list them.
- **Build warnings:** `npm run build` fails on an `astro build` warning that is not listed in `scripts/build-warnings.mjs`. A fence language the highlighter lacks is aliased in `astro.config.mjs`.
- **`npm run check:version-anchors`:** every anchor mike published for an archived version still resolves.

    - It checks only the versions the build contains (`.stage/built-versions.json`) that mike published.
    - CI doesn't fetch `gh-pages`, so it reads mike's ids from `docs-site/scripts/fixtures/published-anchors-<slug>.json`.
    - Regenerate them after a re-pin, while `gh-pages` still exists (#2731 deletes it): `git fetch origin gh-pages && node scripts/check-version-anchors.mjs --write-fixtures`.
    - `DOCS_ANCHORS_FROM_FIXTURES=1` runs the check the way CI does.
- **`npm run check:sidebar`:** every page is in the sidebar exactly once or on the [`unpublished` list](#unpublished-pages), never both.
- **`npm run check:last-updated`:** the built pages show "Last updated" with the right date.

    - On `/next/` it is the last commit of the page's `docs/` source.
    - On `/` and `/vX.Y/` it is the last commit of the snapshot file, so the cut, or a later re-pin or fix.

    `build-site.mjs` sets it when it stages the snapshot; the snapshot files themselves record `lastUpdated: false`.
- **`npm test`:** the version-slug guard, the publish decision and release lookup, the anchor model, the rewrite fact check, the converter, the archive check and the version cut, each with negative controls. The cut suite (`npm run test:cut`) runs the real `cut-version.mjs` on a throwaway copy of the site: a write that fails midway leaves no partial directory, a rerun refuses an existing slug without `--replace`, and the entry added to `docs-versions.mjs` passes the slug and order guard.

## Wide tables

`src/scripts/table-scroll.js`, added to every page by `astro.config.mjs`, wraps each table in a scrolling box. While a table is wider than its box, the box is a focusable region named after the heading above it, so that keyboard users can scroll it in Safari. `npm run test` covers the script.

## Dependency overrides

`docs-site/package.json` has `overrides` that force `css-what` to `^8.1.0`, and `svgo`'s `css-select` to `^7.0.0` (the line built for `css-what` 8), for GHSA-2xp8-p559-r942, GHSA-4x64-245j-54h4 and GHSA-9j36-46c5-8qff. Remove both once `svgo` (through `astro`) ships `css-what` 8.1.0 or later.

A third override forces `parse5` to 8.1.1 for GHSA-wp8c-jm64-5g84, because `hast-util-raw` and `hast-util-from-html` declare `^7.0.0`. Remove it once both accept a fixed `parse5`. `frontend/package.json` carries the same override.

## Deploy

`docs-build` builds `dist/` on every pipeline that runs the docs jobs. `pages` publishes it on `main` and on `v*` tags, so a release tag publishes the site end to end. Nothing pushes to a branch.

On `main`, the first step of `docs-build` is the release lookup, `node scripts/release-lookup.mjs`:

- It asks two questions through `scripts/resolve-docs-version.sh --require-tag`: is the newest listed version's release published, and is the release that `.env.example` names (`APP_VERSION`) published?
- It runs before the dependencies are installed, reads `GITLAB_API_TOKEN`, and writes the answers to `.stage/release-lookup.json`.
- The job then unsets that variable, so the install, the build and the checks run in a minimal environment and read the file instead of asking again.
- A `main` build with no lookup file, or with one written for another version list or `APP_VERSION`, fails.

A deploy replaces the whole site, so `pages` publishes only a build that is not older than what is live. `docs-build` decides, in `docs-site/scripts/publish-decision.mjs`, and writes the reason to `publish-decision.txt`:

- **On `main`,** two kinds of build are not published, and in both the tag pipeline publishes instead:
    - A build that left out the newest listed version, because its release is not published yet. That is the release merge of a GA minor (`X.Y.0`).
    - A complete build whose `.env.example` names a release that has no tag yet, or whose tag guard has not succeeded. That is the release merge of a patch, which re-pins the install pages of an already listed `/vX.Y/`, or of a pre-release, whose pins `/next/` would show.

    A docs push between releases publishes, because `.env.example` then names a published release. While a release stays refused by its tag guard, docs pushes to `main` build but do not publish.
- **On a tag,** only the newest release tag publishes. A re-run of an older tag's pipeline, or a patch on an older line, does not.

A skip exits 3. GitLab shows it as an allowed failure, nothing deploys, and the release guard tolerates it. The job log names the reason.

Any other `pages` failure is a real one. Whether a live Pages deploy behaves this way is verified in #2734.

The `gh-pages` branch that mike wrote to is **frozen**. Nothing writes it. Only `check:version-anchors` and its `--write-fixtures` read it, and only when it is fetched.

Keep it for one release cycle as an archive, then delete it (#2731).
