#!/usr/bin/env bash
# scripts/tests/release-line.test.sh — `release.sh --line X.Y` and patch-line.py (#3640).
#
# Every case runs in a throwaway repository with a local bare origin. glab is a stub that
# answers GETs from files and records each call; git may use only local transports.
# The temporary directory (a few MB) is left for the system to clean up.
#
# Run: bash scripts/tests/release-line.test.sh
set -euo pipefail
# shellcheck disable=SC2046  # word splitting wanted: one variable name per word
unset $(git rev-parse --local-env-vars)
export GIT_ALLOW_PROTOCOL=file

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/release-line-test.XXXXXX")"
pass=0; fail=0; OUT=""; RC=0
ok() { # <description> <condition...>
  local what="$1"; shift
  if "$@"; then pass=$((pass + 1)); else
    echo "  FAIL: $what (rc=$RC)"; sed 's/^/    /' <<<"$OUT"; fail=$((fail + 1)); fi
}
says() { grep -qF -- "$1" <<<"$OUT"; }
silent() { ! says "$1"; }
failed() { [ "$RC" -ne 0 ]; }
worked() { [ "$RC" -eq 0 ]; }

# ─── Fixture ─────────────────────────────────────────────────────────────────
mkdir -p "$TMP/bin" "$TMP/home"
cat > "$TMP/bin/glab" <<'STUB'
#!/usr/bin/env bash
echo "glab $*" >> "$ST/calls"
if [ "$1" != api ]; then
  case "$1 $2" in
    "release create")
      [ ! -e "$ST/release_fail" ] || exit 1
      while [ $# -gt 0 ]; do [ "$1" != --notes-file ] || cp "$2" "$ST/notes"; shift; done ;;
    "mr create") echo "https://gitlab.invalid/x/-/merge_requests/77" ;;
    *) echo "$*" >> "$ST/unexpected"; exit 97 ;;
  esac
  exit 0
fi
shift; [ "$1" != --paginate ] || shift
[ $# -eq 1 ] || { echo "api $*" >> "$ST/unexpected"; exit 97; }  # a method or field would make it a write
[ ! -e "$ST/api_fail" ] || { echo "HTTP 500" >&2; exit 1; }
if [ -e "$ST/fail_on" ] && grep -qF -- "$(cat "$ST/fail_on")" <<<"$1"; then echo "HTTP 503" >&2; exit 1; fi
[ ! -e "$ST/api_html" ] || { echo "<html>"; exit 0; }
file() { if [ -e "$ST/$1" ]; then cat "$ST/$1"; else echo '[]'; fi; }
case "$1" in
  */repository/branches/release%2F9.8) cat "$ST/branch.json" ;;
  */repository/tags/v9.8.1) cat "$ST/tag.json" ;;
  */repository/tags/v9.8.2) cat "$ST/new_tag.json" ;;
  */resource_label_events*) file label_events.json ;;
  *"iids[]="*) python3 - "$1" "$ST" <<'PY'
import json, re, sys
known = lambda f: set(open(f"{sys.argv[2]}/{f}").read().split())
try:
    closed = {str(i["iid"]): {k: i.get(k) for k in ("state", "closed_at")} for i in json.load(open(f"{sys.argv[2]}/issues_security.json"))}
except OSError:
    closed = {}
print(json.dumps([{"iid": int(n), "confidential": n in known("confidential"), "title": f"title of {n}", **closed.get(n, {})}
                  for n in re.findall(r"iids\[\]=(\d+)", sys.argv[1]) if n not in known("unknown")]))
PY
    ;;
  */issues\?labels=security::deferred\&*) file deferred.json ;;
  */issues/*/notes*) echo '[]' ;;
  */issues\?*state=all*labels=security\&*) file issues_security.json ;;
  */issues\?*state=opened*labels=security\&*) file issues_open.json ;;
  */issues\?*) echo '[]' ;;
  */merge_requests\?*state=merged*labels=*) file mrs_labeled.json ;;
  */merge_requests\?*state=opened*) file mrs_opened.json ;;
  */pipelines\?scope=tags*) file tag_pipelines.json ;;
  */pipelines/8/jobs*) cat "$ST/tag_jobs.json" ;;
  */pipelines/9/jobs*) cat "$ST/refused_jobs.json" ;;
  */releases\?*) file releases.json ;;
  */merge_requests\?*state=all*source_branch=*) file mrs_branch.json ;;
  */pipelines/6/jobs*) cat "$ST/status_jobs.json" ;;
  */merge_requests/77) cat "$ST/mr.json" ;;
  */merge_requests/77/versions*) cat "$ST/versions.json" ;;
  */pipelines\?*source=merge_request_event*) file pipelines.json ;;
  */pipelines\?*ref=v9.8.1*) echo "[{\"id\":4,\"source\":\"push\"}]" ;;
  */pipelines\?*) echo '[]' ;;
  */pipelines/4/jobs*) cat "$ST/prev_jobs.json" ;;
  projects/:id) echo '{"id":1}' ;;
  */pipelines/5/jobs*) cat "$ST/jobs.json" ;;
  *) echo "api $1" >> "$ST/unexpected"; exit 97 ;;
esac
STUB
# The chart registry: $ST/charts lists the published versions, $ST/top_app the appVersion of any
# of them, $ST/registry_down makes it unreachable, and $ST/second_read_fails only the second list.
cat > "$TMP/bin/curl" <<'STUB'
#!/bin/sh
for url; do :; done
[ ! -e "$ST/registry_down" ] || exit 22
[ -e "$ST/charts" ] || { echo "curl $*" >> "$ST/unexpected"; exit 97; }
case "$url" in
  */token\?*) echo '{"token":"t"}' ;;
  */tags/list*)
    # The first read is helm-publish's guard, the second is the chart order check.
    if [ -e "$ST/second_read_fails" ]; then
      if [ -e "$ST/read_once" ]; then exit 22; fi
      : > "$ST/read_once"
    fi
    printf '{"name":"x","tags":[%s]}\n' "$(sed 's/[^ ][^ ]*/"&"/g; s/  */,/g' "$ST/charts")" ;;
  */manifests/*) echo '{"config":{"mediaType":"x","digest":"sha256:ab"}}' ;;
  */blobs/*) printf '{"appVersion":"%s"}\n' "$(cat "$ST/top_app")" ;;
  *) echo "curl $url" >> "$ST/unexpected"; exit 97 ;;
esac
STUB
for t in gh wget docker crane helm kubectl ssh cosign; do
  printf '%s\n' '#!/bin/sh' "echo \"$t \$*\" >> \"\$ST/unexpected\"" 'exit 97' > "$TMP/bin/$t"
done
# The real snapshot script needs the docs-site packages, so a stub node writes the pages.
printf '%s\n' '#!/bin/sh' 'exit 0' > "$TMP/bin/npm"
cat > "$TMP/bin/node" <<'STUB'
#!/bin/sh
echo "node $*" >> "$ST/node"
d="src/content/docs/$3"
git show "$2:docs/index.md" > "$d/index.md"
[ -e "$ST/stale" ] || git show "$2:docs/getting-started/installation.md" > "$d/getting-started/installation.md"
[ -e "$ST/stale_upgrade" ] || git show "$2:docs/administration/zero-downtime-upgrade.md" > "$d/administration/zero-downtime-upgrade.md"
STUB
chmod +x "$TMP"/bin/*

g() { git -C "$R" -c user.email=t@t -c user.name=t -c commit.gpgsign=false "$@"; }
SRC="$TMP/src"; R="$SRC"
git init -q "$SRC"; git -C "$SRC" symbolic-ref HEAD refs/heads/main
(
  cd "$SRC"
  mkdir -p scripts changelog.d frontend docs/getting-started helm/visiban docs-site/src/content/docs/v9.8/getting-started
  mkdir -p docs/administration docs-site/src/content/docs/v9.8/administration
  cp "$ROOT"/scripts/{assemble-changelog.sh,check-changelog-markup.sh,classify-release-tag.sh,wait-for-main-pipeline.py} scripts/
  printf '%s\n' '#!/bin/sh' 'exit 0' > scripts/check-docs-version-accuracy.sh; chmod +x scripts/*.sh
  echo readme > changelog.d/README.md
  printf '%s\n' '# Changelog' '' '## [Unreleased]' '' '---' '' '## [9.8.1] — 2000-01-02' '' '### Fixed' '- Old.' > CHANGELOG.md
  for f in .env.example docs/getting-started/installation.md docs-site/src/content/docs/v9.8/getting-started/installation.md; do
    echo 'APP_VERSION=v9.8.1' > "$f"
  done
  printf '%s\n' '  --set backend.image.tag=v9.8.1 \' '  --set frontend.image.tag=v9.8.1' > docs/getting-started/kubernetes.md
  cp docs/getting-started/kubernetes.md docs/administration/zero-downtime-upgrade.md
  cp docs/getting-started/kubernetes.md docs-site/src/content/docs/v9.8/administration/zero-downtime-upgrade.md
  printf '%s\n' '{' '  "version": "9.8.1"' '}' > frontend/package.json
  printf '%s\n' 'FROM web:1-slim AS b' 'FROM b' > frontend/Dockerfile
  # shellcheck disable=SC2016  # literal text
  printf '%s\n' 'docs-deploy:' '  script: [mike deploy]' '  rules:' "    - if: '\$CI_COMMIT_BRANCH == \"main\"'" \
    'github-release:' '  script: [gh release create]' '  rules:' "    - if: '\$CI_COMMIT_TAG'" > .gitlab-ci.yml
  printf '%s\n' 'ghcr.io/visiban/visiban/backend:v9.8.1' 'ghcr.io/visiban/visiban/frontend:v9.8.1' > README.md
  printf '%s\n' '!!! note "Latest release"' '    **9.8.1** is the current stable release.' > docs/index.md
  cp docs/index.md docs-site/src/content/docs/v9.8/index.md
  for i in backend frontend; do
    printf '%s\n' "$i:" '  image:' "    repository: ghcr.io/visiban/visiban/$i" '    tag: "v9.8.1"'
  done > helm/visiban/values.yaml
  printf '%s\n' 'version: 0.1.0' 'appVersion: "9.8.1"' > helm/visiban/Chart.yaml
  # shellcheck disable=SC2016  # literal text
  for _ in 1 2 3 4; do echo '# ${APP_VERSION:?}'; done > docker-compose.prod.yml
  printf '%s\n' 'export const versions = [' "  { slug: 'v9.9', label: 'v9.9', tag: 'v9.9.0' }," \
    "  { slug: 'v9.8', label: 'v9.8', tag: 'v9.8.0' }," ']' > docs-site/docs-versions.mjs
)
echo '{}' > "$SRC/scripts/patch-records.json"; g add -A; g commit -qm "chore: release v9.8.1"
for t in v9.8.0 v9.8.1 v9.8.2-rc.1 v9.7.0-rc.1; do g tag "$t"; done
g branch release/9.8
echo one > "$SRC/one"; echo "Closes a hole (#101)" > "$SRC/changelog.d/101.security.md"
g add -A; g commit -qm "fix: close a hole (#101)"; FIX="$(g rev-parse HEAD)"
echo two > "$SRC/two"; g add -A; g commit -qm "fix: hidden detail (#102)"
echo "A fix without a number" > "$SRC/changelog.d/plain.security.md"; g add -A; g commit -qm "fix: plain"
echo "No number here" > "$SRC/changelog.d/mixed.security.md"; g add -A; g commit -qm "fix: named in passing (#102)"
g rm -q two; g commit -qm "fix: only removes a file, CVE-2026-0001"
echo "Drags work again (#107)" > "$SRC/changelog.d/107.fixed.md"; echo "No number (yet)" > "$SRC/changelog.d/loose.fixed.md"
echo 'FROM web:2-slim' > "$SRC/frontend/Dockerfile"; g add -A; g commit -qm "fix: drags (#107)"
echo "CI only" > "$SRC/changelog.d/108.fixed.md"; g add -A; g commit -qm "ci: a job (#108)"
echo "Hole" > "$SRC/changelog.d/GHSA-6746-7777-8888.security.md"; echo four > "$SRC/four"; g add -A; g commit -qm "fix: four"
sed 's/gh release create/gh release create --verify-tag/' "$SRC/.gitlab-ci.yml" > "$TMP/ci"; cp "$TMP/ci" "$SRC/.gitlab-ci.yml"
g commit -qam "ci: verify the tag"
g tag v9.9.0; g tag v9.10.0-rc.1

N=0
new() { # a fresh origin, clone and stub state
  N=$((N + 1)); W="$TMP/$N"; mkdir -p "$W/st"; ST="$W/st"
  git clone -q --bare "$SRC" "$W/origin.git"
  git clone -q "$W/origin.git" "$W/repo"; R="$W/repo"
  git -C "$R" config user.email t@t; git -C "$R" config user.name t; git -C "$R" config commit.gpgsign false
  : > "$ST/calls"; echo 102 105 > "$ST/confidential"; echo 103 > "$ST/unknown"
  echo '{"created_at":null}' > "$ST/new_tag.json"  # as GitLab answers for a lightweight tag
  BASE="$(g rev-parse 'v9.8.1^{commit}')"
  branch_json true false false
  echo "{\"name\":\"v9.8.1\",\"protected\":true,\"commit\":{\"id\":\"$BASE\"}}" > "$ST/tag.json"
}
branch_json() { # <protected> <developers_can_push> <developers_can_merge>
  echo "{\"name\":\"release/9.8\",\"protected\":$1,\"developers_can_push\":$2,\"developers_can_merge\":$3,\"commit\":{\"id\":\"$(git -C "$W/origin.git" rev-parse release/9.8)\"}}" > "$ST/branch.json"
}
patch() { # [fragment type]  — the branch /patch makes: a backport on the previous tag
  g checkout -q -b chore/release-9.8.2 v9.8.1
  echo fix > "$R/fix"; echo "A repair (#106)" > "$R/changelog.d/106.${1:-fixed}.md"
  g add -A; g commit -qm "fix: a repair (#106)"
}
ENVS=()
sealed() { # <command...>  in the fixture; sets OUT and RC
  RC=0
  OUT="$(cd "$R" && env -i PATH="$TMP/bin:$PATH" HOME="$TMP/home" TMPDIR="$TMP" ST="$ST" GIT_CONFIG_NOSYSTEM=1 \
    GIT_ALLOW_PROTOCOL=file CLASSIFY_RETRY_SECONDS=0 RELEASE_ASSUME_YES=1 RELEASE_SKIP_LATEST_CHECK=1 \
    RELEASE_SKIP_CHART_VERSION_CHECK=1 ${ENVS[@]+"${ENVS[@]}"} "$@" 2>&1)" || RC=$?
}
line() { sealed bash "$ROOT/scripts/release.sh" --line 9.8 "$@"; }
tool() { sealed python3 "$ROOT/scripts/patch-line.py" "$@"; }
origin_refs() { git -C "$W/origin.git" for-each-ref; }
refs() { origin_refs; g for-each-ref refs/heads refs/tags; g status --porcelain; }
no_writes() { ! grep -qv '^glab api ' "$ST/calls" && [ ! -e "$ST/unexpected" ] && [ "$(refs)" = "$BEFORE" ]; }
wrote() { grep -qF -- "$1" "$ST/calls"; }
at() { [ "$(git -C "$W/origin.git" rev-parse -q --verify "$1" || true)" = "$2" ]; }

# ─── Version and dry run ─────────────────────────────────────────────────────
new; BEFORE="$(refs)"
line --dry-run
ok "a dry run works from main" worked
ok "the next number is the highest stable patch plus one; v9.8.2-rc.1 does not count" says "the next patch is v9.8.2."
ok "an older line does not take :latest" says ":9.8 will move to v9.8.2, and backend:latest/frontend:latest will NOT be touched"
for step in "/patch 9.8" "commit locally" "open one merge request into release/9.8" "The user merges it" \
  "tag the merge request's head commit v9.8.2" "create the GitLab Release" "release-main-pipeline-guard" "--docs" "www.visiban.com"; do
  ok "the dry run prints the step: $step" says "$step"
done
ok "a dry run writes nothing" no_writes
ok "security fragments on main do not make the patch a security patch" silent "--go-ahead"
line --dry-run --security
ok "a security dry run names the go-ahead" says "--push --go-ahead"
ok "a security dry run names the advisory" says "Publish the security advisory"
new; echo '[{"iid":101,"confidential":false,"author":{"username":"x"},"description":""}]' > "$ST/deferred.json"; BEFORE="$(refs)"
line --dry-run
ok "an open security::deferred issue does not stop a dry run" worked
ok "which lists it" says "#101 confidential=false"
ok "as a warning" says "WARN: only this dry run goes on"
ok "and still prints the plan" says "The steps for v9.8.2"
ok "and writes nothing" no_writes
for stage in "" --push --tag; do
  patch; line $stage; ok "but it stops the ${stage:-prepare} stage" says "open security::deferred issue(s)"
  ok "with a failure (${stage:-prepare})" failed
  g checkout -q main; g branch -q -D chore/release-9.8.2
done
sealed bash "$ROOT/scripts/release.sh" --line 9.7 --dry-run
ok "a line with only pre-releases is refused" failed
ok "and says why" says "no stable v9.7.* tag"
sealed bash "$ROOT/scripts/release.sh" --line 9.9 --dry-run
ok "the newest line with no release branch is refused" says "release/9.9 does not exist"
ok "the newest stable line does announce :latest" says "frontend:latest (and :9.9) will move to v9.9.1"
for bad in "9.8.2" "--push --tag" "--bogus"; do
  # shellcheck disable=SC2086
  line $bad; ok "arguments '$bad' are a usage error" [ "$RC" -eq 2 ]
done
new; g tag -d v9.8.1 >/dev/null
line --dry-run; ok "a clone without the previous tag is refused" says "missing in this clone"

# ─── Refusals ────────────────────────────────────────────────────────────────
refused() { # <description> <expected text> [stage]
  # shellcheck disable=SC2086  # the stage may be two words
  BEFORE="$(refs)"; : > "$ST/calls"; line ${3:-}
  ok "$1 is refused" failed; ok "$1 is refused for that reason" says "$2"; ok "$1 changes nothing" no_writes
}
for stage in --dry-run "" --push --tag; do
  new; patch; git -C "$W/origin.git" branch -q -D release/9.8
  refused "a missing release branch (${stage:-prepare})" "release/9.8 does not exist" "$stage"
  new; patch; branch_json false false false
  refused "an unprotected release branch (${stage:-prepare})" "only Maintainers" "$stage"
  new; patch; echo x >> "$R/README.md"
  refused "a dirty tree (${stage:-prepare})" "working tree is not clean" "$stage"
done
new; patch; branch_json true true false; refused "a branch Developers can push to" "only Maintainers"
new; patch; branch_json true false true; refused "a branch Developers can merge to" "only Maintainers"
new; patch; branch_json null false false; refused "protection that is not reported" "only Maintainers"
new; patch; sed -i.bak 's/true/false/' "$ST/tag.json"; refused "an unprotected previous tag" "not a protected tag"
new; patch; touch "$ST/api_fail"; refused "a GitLab error" "deferred"
new; refused "a branch that is not the patch branch" "this stage runs on chore/release-9.8.2"
new; g checkout -q -b chore/release-9.8.2 v9.8.1; g merge -q --no-ff -m m origin/main
refused "a merge commit on the patch branch" "contains a merge commit"
new; patch; git -C "$W/origin.git" update-ref refs/heads/release/9.8 "$(g rev-parse origin/main)"; branch_json true false false
refused "a release branch with changes of its own" "has changes that are not in v9.8.1"
new; patch; g rm -q scripts/wait-for-main-pipeline.py; g commit -qm x
refused "a line without the guard's patch path" "predates patch releases"
new; patch; refused "a push before the release commit exists" "no 9.8.2 release commit yet" --push
new; patch; g commit -q --allow-empty -m "fix: more (#105)"; refused "a commit that names a confidential issue" "confidential: #105"
new; patch; echo "# see #103" > "$R/note"; g add -A; g commit -qm x
refused "an added line with an unreadable issue" "possibly confidential: #103"

new; patch; echo "# see #105" > "$R/note"; g add -A; g commit -qm x; g rm -q note; g commit -qm y
refused "a reference that a later commit removes" "confidential: #105"
new; patch; echo 1234 >> "$ST/confidential"; echo x > "$R/test_import_1234.py"; g add -A; g commit -qm x
refused "a new file named after a confidential issue" "confidential: #1234"
new; patch; echo '*.svg binary' > "$R/.gitattributes"; echo '<!-- #105 -->' > "$R/a.svg"; g add -A; g commit -qm x
refused "a reference in text that git calls binary" "confidential: #105"
new; patch; line; echo "Late (#106)" > "$R/changelog.d/late.fixed.md"; g add -A; g commit -qm late
refused "a changelog entry added after the notes were written" "its notes would lack them" --push
new; patch; line
for path in repository/tags iids state=opened\&per_page; do
  echo "$path" > "$ST/fail_on"; refused "a push when GitLab fails on $path" "HTTP 503" --push; rm "$ST/fail_on"
done

# Numbers that main already names, and advisory ids, are not refused. Not knowing main is.
new; patch; echo "x" > "$R/changelog.d/GHSA-6746-7777-8888.fixed.md"; g add -A; g commit -qm "fix: named on main (#102)"
echo 102 6746 7777 8888 > "$ST/confidential"; line
ok "a confidential number that main already names passes" worked
ok "and is reported" says "Confidential, but main already names them: #102. Read"
ok "an advisory id in a file name is not looked up as an issue" [ "$(grep -c 6746 "$ST/calls")" -eq 0 ]
new; patch; echo "x" > "$R/changelog.d/x.fixed.md"; g add -A; g commit -qm "fix: named on main (#102)"; echo 102 >> "$ST/unknown"; line
ok "a number that GitLab does not return but main names passes" worked
ok "and is listed" says "Not returned by GitLab, but main already names them: #102. Read"
ok "and nothing is called not confidential" silent "none confidential"
new; patch; g update-ref -d refs/remotes/origin/main
refused "a clone that has no origin/main to compare with" "origin/main cannot be read"
new; patch; awk '{print} /CI_COMMIT_BRANCH/{print "    - if: $CI_COMMIT_TAG"}' "$R/.gitlab-ci.yml" > "$W/c"; cp "$W/c" "$R/.gitlab-ci.yml"; g commit -qam "docs on tags"
for stage in --dry-run "" --push --tag; do
  refused "a line that deploys docs on a tag (${stage:-prepare})" "deploys docs on a version tag (docs-deploy)" "$stage"
done

# A failed version check undoes the edits and keeps the branch with its fixes.
new; patch; sed -i.bak 's/^appVersion/"appVersion"/' "$R/helm/visiban/Chart.yaml"; rm "$R/helm/visiban/Chart.yaml.bak"
g commit -qam "break the chart"; refused "a version that cannot be bumped" "version consistency check(s) failed"
ok "the patch branch is still checked out" [ "$(g branch --show-current)" = chore/release-9.8.2 ]

# ─── Prepare, push, tag ──────────────────────────────────────────────────────
new; patch; FIXED="$(g rev-parse HEAD)"; ORIGIN="$(origin_refs)"
line
ok "prepare works" worked
ok "prepare is one commit on top of the fixes" [ "$(g rev-parse HEAD^)" = "$FIXED" ]
ok "prepare leaves nothing uncommitted" [ -z "$(g status --porcelain)" ]
ok "prepare stays on the patch branch" [ "$(g branch --show-current)" = chore/release-9.8.2 ]
ok "prepare pushes nothing" [ "$(origin_refs)" = "$ORIGIN" ]
ok "prepare calls no write API" [ "$(grep -cv '^glab api ' "$ST/calls")" -eq 0 ]
for f in .env.example frontend/package.json README.md helm/visiban/values.yaml helm/visiban/Chart.yaml docs/index.md \
  docs/getting-started/installation.md docs/getting-started/kubernetes.md docs/administration/zero-downtime-upgrade.md \
  docs-site/src/content/docs/v9.8/administration/zero-downtime-upgrade.md docs-site/src/content/docs/v9.8/getting-started/installation.md; do
  OUT="$(cat "$R/$f")"
  ok "$f names the patch" says 9.8.2
  ok "$f no longer names the previous release" silent 9.8.1
done
OUT="$(cat "$R/CHANGELOG.md")"; ok "the fragment became a dated section" says "A repair (#106)"
line; ok "preparing twice is refused" says "already has a 9.8.2 section"
HEAD_SHA="$(g rev-parse HEAD)"
line --push
ok "push works for an ordinary patch" worked
ok "push sends the branch" at refs/heads/chore/release-9.8.2 "$HEAD_SHA"
ok "push opens the merge request into the release branch" \
  wrote "--source-branch chore/release-9.8.2 --target-branch release/9.8 --squash-before-merge=false"
ok "push stops before the merge" says "Stopped before the merge"
echo '[{"iid":77}]' > "$ST/mrs_opened.json"; : > "$ST/calls"
line --push; ok "pushing again reuses the open merge request" says "Updated the open merge request !77"
ok "and creates no second one" [ "$(grep -c 'mr create' "$ST/calls")" -eq 0 ]

mr_state() { # the user merged it on GitLab
  local tip
  tip="$(git -C "$R" -c user.email=t@t -c user.name=t commit-tree "$HEAD_SHA^{tree}" -p "$BASE" -p "$HEAD_SHA" -m merge)"
  g push -q origin "$tip:refs/heads/release/9.8"; branch_json true false false
  echo "[{\"id\":1,\"head_commit_sha\":\"$HEAD_SHA\",\"base_commit_sha\":\"$BASE\",\"created_at\":\"2026-01-01T00:00:00.000Z\"}]" > "$ST/versions.json"
  echo '[{"id":1,"name":"release-main-pipeline-guard","status":"success"}]' > "$ST/prev_jobs.json"
  echo "{\"iid\":77,\"state\":\"merged\",\"sha\":\"$HEAD_SHA\",\"target_branch\":\"release/9.8\",\"source_project_id\":1,\"target_project_id\":1,\"diff_refs\":{\"base_sha\":\"$BASE\"}}" > "$ST/mr.json"
  echo "[{\"id\":5,\"sha\":\"$HEAD_SHA\",\"source\":\"merge_request_event\",\"created_at\":\"2026-01-01T00:01:00.000Z\",\"ref\":\"refs/merge-requests/77/head\"}]" > "$ST/pipelines.json"
  python3 - "$ROOT/scripts/wait-for-main-pipeline.py" > "$ST/jobs.json" <<'PY'
import importlib.util, json, os, sys
sys.path.insert(0, os.path.dirname(sys.argv[1]))
s = importlib.util.spec_from_file_location("g", sys.argv[1])
m = importlib.util.module_from_spec(s)
sys.modules["g"] = m
s.loader.exec_module(m)
print(json.dumps([{"id": i, "name": n, "status": "success"} for i, n in enumerate(m.MR_REQUIRED)]))
PY
}
refused "a tag before the merge" "no merge-request pipeline tested" --tag
mr_state
for change in 's/"merged"/"opened"/|not merged' \
  's/"base_sha":"./"base_sha":"z/|has a diff that starts at' 's/"source_project_id":1/"source_project_id":2/|does not come from a branch'; do
  cp "$ST/mr.json" "$W/keep"; sed "${change%%|*}" "$W/keep" > "$ST/mr.json"
  refused "a merge request with ${change%%|*}" "${change#*|}" --tag
  cp "$W/keep" "$ST/mr.json"
done
cp "$ST/versions.json" "$W/keep"; sed 's/T00:00/T09:00/' "$W/keep" > "$ST/versions.json"
refused "a pipeline older than the diff" "did not start after its diff was last computed" --tag; cp "$W/keep" "$ST/versions.json"
cp "$ST/prev_jobs.json" "$W/keep"; sed 's/success/failed/' "$W/keep" > "$ST/prev_jobs.json"
refused "a previous release that was refused" "has no green release-main-pipeline-guard" --tag; cp "$W/keep" "$ST/prev_jobs.json"
echo 106 >> "$ST/confidential"; refused "a tag for an issue made confidential meanwhile" "confidential: #106" --tag; echo 102 105 > "$ST/confidential"
for path in repository/branches iids merge_requests/77 pipelines/5/jobs; do
  echo "$path" > "$ST/fail_on"; refused "a tag when GitLab fails on $path" "HTTP 503" --tag; rm "$ST/fail_on"
done
cp "$ST/branch.json" "$W/keep"
TIP="$(git -C "$W/origin.git" rev-parse release/9.8)"; git -C "$W/origin.git" update-ref refs/heads/release/9.8 "$BASE"; branch_json true false false
refused "a head that is not in the release branch" "was it squashed or rebased?" --tag
git -C "$W/origin.git" update-ref refs/heads/release/9.8 "$TIP"; cp "$W/keep" "$ST/branch.json"
printf '%s\n' '#!/bin/sh' 'exit 1' > "$W/origin.git/hooks/pre-receive"; chmod +x "$W/origin.git/hooks/pre-receive"
refused "a tag that the remote rejects" "the local tag is removed" --tag; rm "$W/origin.git/hooks/pre-receive"
cp "$ST/jobs.json" "$W/keep"
sed 's/"success"/"failed", "allow_failure": true/' "$W/keep" > "$ST/jobs.json"; refused "a red pipeline" "is not green" --tag
echo '[{"id":1,"name":"x","status":"success"}]' > "$ST/jobs.json"
refused "a pipeline without the required jobs" "missing, but a patch release needs it" --tag
cp "$W/keep" "$ST/jobs.json"; : > "$ST/calls"
line --tag
ok "tag works once merged and green" worked
ok "the tag is the merge request's head, not the merge commit" at refs/tags/v9.8.2 "$HEAD_SHA"
ok "the release is created" wrote "glab release create v9.8.2 --name v9.8.2"
ok "the release has the dated section" grep -qF "A repair (#106)" "$ST/notes"
ok "nothing ever merges" [ "$(grep -c 'mr merge' "$ST/calls")" -eq 0 ]
line --tag; ok "a second --tag cannot cut the next number" failed

# The tag is pushed but the release is not created: say how to finish, with the notes kept.
new; patch; line; HEAD_SHA="$(g rev-parse HEAD)"; mr_state; touch "$ST/release_fail"; line --tag
ok "a failed release creation is an error" failed
ok "and prints the command that finishes it" says "  glab release create v9.8.2 --name v9.8.2 --notes-file $TMP/release-notes-v9.8.2."

# ─── Security mode ───────────────────────────────────────────────────────────
for how in flag fragment; do
  new
  if [ "$how" = flag ]; then patch; line --security; else patch security; line; fi
  ok "security ($how): prepare works and asks for the go-ahead" says "only when they say so"
  # The flag is left off from here on: the mode has to survive that.
  refused "security ($how): a push before the go-ahead" "Nothing was pushed" --push
  line --push --go-ahead; HEAD_SHA="$(g rev-parse HEAD)"
  ok "security ($how): the go-ahead allows the push" at refs/heads/chore/release-9.8.2 "$HEAD_SHA"
  mr_state; refused "security ($how): a tag before the go-ahead" "Nothing was pushed" --tag
  line --tag --go-ahead; ok "security ($how): the go-ahead allows the tag" at refs/tags/v9.8.2 "$HEAD_SHA"
done
new; patch; line; refused "security: the flag given only at --push" "Nothing was pushed" "--push --security"
refused "security: and left off the time after" "Nothing was pushed" --push
new; patch security; line; g commit -q --allow-empty -m "fix: late (#105)"
line --push --go-ahead; ok "the go-ahead does not skip the confidentiality check" says "confidential: #105"
ENVS=(RELEASE_PUBLIC_REFS=105); line --push --go-ahead; ENVS=(); ok "a number the user cleared passes" worked

# ─── Chart version order ─────────────────────────────────────────────────────
chart() { # <chart version> <published versions> <appVersion of the newest> [newest]  — prepare runs the check
  new; patch
  [ "${4:-}" != newest ] || git -C "$W/origin.git" tag -d v9.9.0 >/dev/null
  sed "s/^version: .*/version: $1/" "$R/helm/visiban/Chart.yaml" > "$W/c"; cp "$W/c" "$R/helm/visiban/Chart.yaml"
  g commit -qam "chart version" --allow-empty
  echo "$2" > "$ST/charts"; echo "$3" > "$ST/top_app"
}
ENVS=(RELEASE_SKIP_CHART_VERSION_CHECK=)
chart 0.2.1 "0.0.9 0.2.0" 9.8.1 newest; line
ok "newest line: a chart above the last stable one is accepted" worked
chart 0.1.0 "0.0.9 0.2.0" 9.8.1 newest
refused "newest line: a chart below the last stable one" "is not above 0.2.0"
chart 0.10.0 "0.9.0 0.11.0-rc.1" 9.8.1 newest; line
ok "newest line: versions compare as numbers, and a pre-release chart is no floor" worked
chart 0.1.0 "0.0.9 0.5.0" 9.9.0; line
ok "older line: a chart below the newest stable one is accepted" worked
chart 0.6.0 "0.0.9 0.5.0" 9.7.0
refused "older line: a chart above the newest stable one" "is not below 0.5.0"
chart 0.2.1 "" 9.8.1 newest
refused "a registry that lists no stable chart" "lists no stable chart version"
chart 0.2.1 "0.2.0" 9.8.1 newest; touch "$ST/registry_down"
refused "a registry that cannot be read" "could not read"
chart 0.2.1 "0.2.0" 9.8.1 newest; touch "$ST/second_read_fails"
refused "a chart order check that cannot read the registry" "could not read the published chart versions"
for v in 0.8.0 0.8.1 0.9.0; do
  chart "$v" "0.7.0 0.8.0-alpha.1 0.8.0-alpha.4 0.8.0-beta.1 0.10.0-alpha.1" 9.8.1 newest
  refused "newest line: chart $v against a newer pre-release's 0.8.0" "is not below 0.8.0, the chart of a newer pre-release"
done
chart 0.7.1 "0.7.0 0.7.0-rc.1 0.8.0-alpha.1 0.10.0-alpha.1" 9.8.1 newest; line
ok "newest line: a chart between the last stable one and the newer pre-release is accepted" worked
chart 0.1.0 "0.0.9 0.2.0" 9.8.1 newest; ENVS=(); line; ENVS=(RELEASE_SKIP_CHART_VERSION_CHECK=)
refused "newest line: a push with a chart below the last stable one" "is not above 0.2.0" --push
ENVS=(); line --push; HEAD_SHA="$(g rev-parse HEAD)"; mr_state; ENVS=(RELEASE_SKIP_CHART_VERSION_CHECK=)
refused "newest line: a tag with a chart below the last stable one" "is not above 0.2.0" --tag
ENVS=()

# ─── Candidates ──────────────────────────────────────────────────────────────
labeled='[{"iid":101,"state":"closed","closed_at":"2999-01-01"},{"iid":102,"state":"closed","closed_at":"2999-01-01"},{"iid":104,"state":"closed","closed_at":"2999-01-01"}]'
new; echo "$labeled" > "$ST/issues_security.json"; echo '[{"iid":101,"state":"opened"},{"iid":109,"state":"opened"},{"iid":105,"state":"opened"}]' > "$ST/issues_open.json"
echo "[{\"iid\":9,\"merge_commit_sha\":\"$(g rev-parse origin/main)\",\"description\":\"\"}]" > "$ST/mrs_labeled.json"
BEFORE="$(refs)"; tool candidates 9.8; FIRST="$OUT"
ok "candidates works" worked
ok "a fix found twice shows both signals" \
  says "found by: label security on a closed issue; label security on an open issue; security changelog fragment. no trace of it on the line"
part() { sed -n "/^## $1/,/^## /p" <<<"$FIRST"; }
in_part() { grep -qF -- "$2" <<<"$(part "$1")"; }
not_in() { ! in_part "$@"; }
ok "every candidate is said to need a decision" says "Every one needs a decision."
ok "an open issue without a commit is listed, as possibly fixed already" in_part "open security issues" "- #109 title of 109"
ok "with the reason" in_part "open security issues" "its fix may already be on main"
ok "a confidential one by number only" in_part "open security issues" "- #105 (confidential)"
ok "an open issue whose fix is on main is with the fixes" in_part "not on the line" "- #101 "
ok "a bug fix is listed apart" in_part "bug fixes, choose" "- #107 title of 107  [not on the line]"
ok "also without a number" in_part "bug fixes, choose" "- changelog.d/loose.fixed.md No number (yet)"
ok "and not among the security candidates" not_in "not on the line" "#107"
ok "a security candidate is not among the bug fixes" not_in "bug fixes, choose" "#101"
ok "a change to no shipped file is in a group" in_part "bug fixes, choose" "### CI, tests, docs or tooling only (1): may be left out as a group, with one reason"
ok "an advisory in a file name is no issue number" says "- changelog.d/GHSA-6746-7777-8888.security.md"
ok "nor looked up as one" silent "#6746"
ok "base images are compared with main" says "- frontend/Dockerfile: web 1-slim -> 2-slim"
ok "a labeled merge request is a candidate" says "- !9"
ok "a labeled issue with no commit cannot be judged" says "no commit on main names it"
ok "a fragment without a number is still listed" says "- changelog.d/plain.security.md"
ok "a confidential issue is a number" says "- #102 (confidential)"
ok "its title is not printed" silent "title of 102"
ok "its commit subject is not printed" silent "hidden detail"
ok "nor through a row that has no number" silent "named in passing"
ok "a fix that only deletes files is listed" says "- CVE-2026-0001"
ok "candidates writes nothing" no_writes
tool candidates 9.8; ok "the list is reproducible" [ "$OUT" = "$FIRST" ]
for broken in api_fail api_html; do
  touch "$ST/$broken"; tool candidates 9.8; rm "$ST/$broken"
  ok "candidates stops on $broken" failed; ok "with no list ($broken)" silent "## "
done
g checkout -q -b newer origin/main; g commit -q --allow-empty -m newer; g push -q origin newer:main
g clone -q "$TMP/1/origin.git" "$W/behind" 2>/dev/null; git -C "$W/behind" remote set-url origin "$W/origin.git"; KEEP="$R"; R="$W/behind"
tool candidates 9.8; ok "candidates stops when the clone is behind" says "is not in this clone"
git clone -q --depth 1 "file://$W/origin.git" "$W/shallow"; R="$W/shallow"
tool candidates 9.8; ok "candidates stops in a shallow clone" says "this clone is shallow"
R="$KEEP"; mv "$W/origin.git" "$W/gone"
tool candidates 9.8; ok "candidates stops when git cannot read the remote" failed; ok "with no list (git)" silent "## "

new; echo "$labeled" > "$ST/issues_security.json"
g checkout -q -b side origin/release/9.8; g cherry-pick -x "$FIX" >/dev/null; g push -q origin side:release/9.8
tool candidates 9.8 --all; ok "a cherry-pick is on the line" says "cherry-pick trailer"
tool candidates 9.8; ok "so it is counted and not listed" says "1 more are on the line already"
ok "and --all is named" says "--all lists those too"; ok "with no row" silent "- #101"
new; patch; tool tag-jobs
ok "tag-jobs names a job that differs from main" says "differ from main (1): github-release"
ok "and a safeguard that the line lacks" says "missing here: github-release: --verify-tag"
new; patch; mkdir -p "$R/backend"
echo 'a==1.0' > "$R/backend/requirements.lock"; echo a > "$R/backend/requirements.txt"
pins() { echo "{\"packages\":{\"node_modules/s\":{\"version\":\"$1\"},\"node_modules/@playwright/test\":{\"version\":\"1.2.3\",\"dev\":true}}}"; }
pins 1.0.0 > "$R/frontend/package-lock.json"; echo '  image: mcr.microsoft.com/playwright:v1.2.3-noble' >> "$R/.gitlab-ci.yml"
g add -A; g commit -qm locks; g tag locks; pins 1.1.0 > "$R/frontend/package-lock.json"
tool lock-changes locks
ok "lock-changes reports both lock files" says "compatible (0)"
ok "with the frontend's shipped packages" says "  s 1.0.0 -> 1.1.0"
sed 's/playwright:v1.2.3/playwright:v1.2.4/' "$R/.gitlab-ci.yml" > "$TMP/ci-pw"; cp "$TMP/ci-pw" "$R/.gitlab-ci.yml"
tool lock-changes locks
ok "lock-changes refuses a Playwright that does not match the CI image" failed
ok "and prints no report" silent "frontend, shipped"
new; echo "$labeled" > "$ST/issues_security.json"
g checkout -q -b hand origin/release/9.8; echo other > "$R/x"; g add -A; g commit -qm "fix: by hand (#101)"; g push -q origin hand:release/9.8
tool candidates 9.8; ok "a hand-made backport cannot be judged; it is not called done" says "with no cherry-pick trailer or equal patch"

# A labeled issue that only a test names: its fix may be a commit that names no issue.
new; echo '[{"iid":110,"state":"closed","closed_at":"2999-01-01"}]' > "$ST/issues_security.json"
g checkout -q -b later origin/main; mkdir -p "$R/tests"; echo t > "$R/tests/test_hole.py"; g add -A; g commit -qm "test: the hole (#110)"
g push -q origin later:main; tool candidates 9.8
ok "a security-labeled issue with only a test commit cannot be judged" says "so the fix may name no issue"
ok "it is listed as cannot tell" grep -q '#110' <<<"$(sed -n '/^## cannot tell/,/^## open/p' <<<"$OUT")"
ok "and is not in a group that may be left out" silent "- #110 title of 110  ["
g checkout -q -b part origin/release/9.8; echo part > "$R/part"; g add -A
g commit -qm "test: a part" -m "(cherry picked from commit $(g rev-parse later), one part)"; g push -q origin part:release/9.8
tool candidates 9.8; ok "the earlier reason stays with it" says "so the fix may name no issue. A cherry-pick trailer names it with a restriction"

# ─── What earlier patches had and passed over ────────────────────────────────
# Dates far ahead, so that v9.8.2 is newer than the fixture's main and older than what follows it.
dated() { local d="$1"; shift; GIT_AUTHOR_DATE="2000-01-01T00:00:00Z" GIT_COMMITTER_DATE="${d}T00:00:00Z" g "$@"; }
released() { # <entry...>  — v9.8.2 with these release notes, on what is checked out
  local e; { echo '## [9.8.2] — 2099-01-01'; echo; echo "### ${HEADING:-Security}"; for e; do echo "- $e"; done; echo; } > "$W/notes"
  awk -v f="$W/notes" '/^## \[9.8.1\]/{while ((getline l < f) > 0) print l} {print}' "$R/CHANGELOG.md" > "$W/c"; cp "$W/c" "$R/CHANGELOG.md"
  g add -A; dated 2099-01-01 commit -qm "chore: release v9.8.2"; g tag v9.8.2; g push -q origin v9.8.2 "HEAD:refs/heads/release/9.8"; g checkout -q main
}
on_line() { g checkout -q -B cut v9.8.1; }
later() { # <message> [file]  — on main after v9.8.2
  g checkout -q -B later origin/main; mkdir -p "$(dirname "$R/${2:-later}")"; echo "$1" >> "$R/${2:-later}"; g add -A
  dated 2099-02-01 commit -qm "$1"; g push -q origin later:main; g checkout -q main
}
merged_later() { # <message>  — written before v9.8.2 was cut, merged after it
  g checkout -q -B side origin/main; echo x > "$R/side"; g add -A; dated 2001-01-01 commit -qm "$1"
  g checkout -q -B later origin/main; dated 2099-02-01 merge -q --no-ff -m "merge" side; g push -q origin later:main; g checkout -q main
}
raw_record() { g checkout -q -B record origin/main; echo "$1" > "$R/scripts/patch-records.json"; g add -A; dated 2099-01-02 commit -qm "record"
  g push -q origin record:main; g checkout -q main; }
record() { raw_record "{\"9.8\": {\"patch\": \"$1\", \"main\": \"$2\"}}"; }
closed() { echo "[{\"iid\":$1,\"state\":\"closed\",\"closed_at\":\"$2\"${3:-}}]" > "$ST/issues_security.json"; }
row() { grep -q -- "^- $1\( \|\$\)" <<<"$OUT"; }
no_row() { ! row "$1"; }
field() { # <id> <field> <JSON value>  — in the --json output
  python3 -c 'import json, sys
r = [r for r in json.loads(sys.argv[1])["candidates"] if r["id"] == sys.argv[2]]
sys.exit(not (len(r) == 1 and r[0][sys.argv[3]] == json.loads(sys.argv[4])))' "$OUT" "$@"; }

# The line's own release notes, without any record.
new; closed 101 2999-01-01; on_line; released "Holes are shut (#101)" "A fix without a number" "Drags again (#107)" "A file is gone, for CVE-2026-0001"; BEFORE="$(refs)"; tool candidates 9.8
ok "notes: the list works" worked
ok "notes: a security issue that they name is not listed" no_row "#101"
ok "notes: nor a bug fix that they name" no_row "#107"
ok "notes: nor a fragment without a number whose text they have" no_row changelog.d/plain.security.md
ok "notes: nor an advisory that they name" no_row CVE-2026-0001
ok "notes: they are counted" says "4 more are on the line already, by its release notes"
ok "notes: what they do not name is listed" row changelog.d/loose.fixed.md
ok "notes: and that there is no record is said" says "There is no record of what an earlier patch of 9.8 was judged against"
ok "notes: nothing is written" no_writes
tool candidates 9.8 --all; ok "notes: --all lists them" row "#101"
ok "notes: with the reason" says "the 9.8.2 release notes have it"
ok "notes: also the bug fix" says "- #107 title of 107  [on the line]"
echo '[{"iid":101,"state":"opened"}]' > "$ST/issues_open.json"; tool candidates 9.8; rm "$ST/issues_open.json"
ok "notes: an open issue is listed all the same" row "#101"
later "fix: more of it (#107)"; tool candidates 9.8
ok "notes: a later commit on main brings an issue back" row "#107"
merged_later "fix: the rest (#101)"; tool candidates 9.8
ok "notes: so does one that was written before the release and merged after it" row "#101"
ok "notes: and why is said" says "The 9.8.2 release notes have it, but a commit came to main later"
new; on_line; echo x > "$R/x"; g add -A; g commit -qm "fix: a part" -m "(cherry picked from commit $FIX, the import part only)"
released "Holes are shut (#101)"; tool candidates 9.8
ok "notes: a trailer for a part outweighs them" row "#101"; ok "notes: as cannot tell" says "only a part of it may be on the line"
new; on_line; echo x > "$R/x"; g add -A; g commit -qm "fix: by hand (#101)"; g revert --no-edit HEAD >/dev/null; released "Holes are shut (#101)"
tool candidates 9.8; ok "notes: so does a revert on the line" row "#101"
new; on_line; echo "Reworded" > "$R/changelog.d/101.security.md"; echo x > "$R/changelog.d/107.fixed.md"; g add -A; g commit -qm "fix: by hand"
g rm -q changelog.d/107.fixed.md; g commit -qm "withdraw it"; g rm -q changelog.d/101.security.md; released "Reworded again"; tool candidates 9.8
ok "notes: the fragment they were made from names the issue" no_row "#101"
ok "notes: a fragment that was withdrawn does not" row "#107"

new; on_line; released "Something else, and the rest is tracked in #107"; tool candidates 9.8
ok "notes: an issue that they only mention is listed" row "#107"
new; on_line; released "Part of it is gone, the rest (#107) comes later"; tool candidates 9.8
ok "notes: also one in parentheses before the end of an entry" row "#107"
new; on_line; released "**Drags again** (#107). What you may notice: nothing"; tool candidates 9.8
ok "notes: a number after the bold title of an entry counts" no_row "#107"
new; on_line; released "The image still has CVE-2026-0001, which has no fix yet"; tool candidates 9.8
ok "notes: an advisory that they call unfixed is listed" row CVE-2026-0001
new; on_line; HEADING=Fixed released "An error is gone (#101)" "Drags again (#107)"; tool candidates 9.8
ok "notes: a security fix that they name only as an ordinary one is listed" row "#101"
ok "notes: with the reason" says "but not as a security fix, which it is on main"
ok "notes: an ordinary fix is not" no_row "#107"

new; JUDGED="$(g rev-parse origin/main)"; g checkout -q -B later origin/main; dated 2050-01-01 commit -q --allow-empty -m "fix: more of it (#107)"
g push -q origin later:main; on_line; released "Drags again (#107)"; tool candidates 9.8
ok "notes: without a record, what came to main before the release counts as in it" no_row "#107"
record 9.8.2 "$JUDGED"; tool candidates 9.8
ok "notes: with one, a commit that came after the judging brings the issue back" row "#107"

# What the notes name is not new, but they do not prove that all of it came along.
new; closed 101 2000-01-01; on_line; released "Closes a hole (#101)" "Another text (#107)"; tool candidates 9.8
ok "check: the same security text and an issue closed before the release need no check" silent "Check these"
new; closed 101 2000-01-01; on_line; released "Closes a part of a hole (#101)"; tool candidates 9.8
ok "check: an issue whose security text on main differs is not listed" no_row "#101"
ok "check: but named" says "a part of what main has: #101 (the security text on main differs from the release notes)"
ok "check: on one line" [ "$(grep -c '#101' <<<"$OUT")" -eq 1 ]
tool candidates 9.8 --json; ok "check: also in --json" field "#101" check '["the security text on main differs from the release notes"]'
new; closed 101 2999-01-01; on_line; released "Closes a hole (#101)"; tool candidates 9.8
ok "check: an issue closed after the release is not listed" no_row "#101"
ok "check: but named, with that reason" says "a part of what main has: #101 (closed after the release)"
echo 101 > "$ST/confidential"; tool candidates 9.8; ok "check: a confidential one by number only" silent "title of 101"

# Dependency fixes are judged by the versions in the lock files at the release tag.
bump() { # <message> <lock line> [file]  — on main after v9.8.2
  g checkout -q -B later origin/main; mkdir -p "$R/backend"; echo "$2" > "$R/backend/requirements.lock"
  [ -z "${3:-}" ] || { mkdir -p "$(dirname "$R/$3")"; echo '{"packages":{"node_modules/p":{"version":"1.0.0"}}}' > "$R/$3"; }
  g add -A; dated 2099-02-01 commit -qm "$1"; g push -q origin later:main; g checkout -q main
}
new; on_line; mkdir -p "$R/backend"; echo 'a==1.2.1' > "$R/backend/requirements.lock"; released "Something else"
bump "chore: a lock" "a==1.0"
bump "fix(deps): a, CVE-2026-1001" "a==1.2.0"; bump "fix(deps): a, CVE-2026-1002" "a==1.2.1"
bump "fix(deps): a, CVE-2026-1003" "a==1.3"; bump "fix(deps): a, CVE-2026-1004" "a==1.2.0" src/app.py
bump "chore: back" "a==1.0"; bump "fix(deps): a, CVE-2026-1008" "a==1.1"
bump "chore: back" "a==1.0"; bump "fix(deps): a, CVE-2026-1005" "a==1.2.0" frontend/package-lock.json
bump "chore: back" "a==1.0"; bump "fix(deps): a, CVE-2026-1006" "a==1.2.0" sdk/package-lock.json
bump "fix(deps): a, CVE-2026-1007" "a @ git+https://x.invalid/a"; tool candidates 9.8
ok "versions: a newer one on the line counts as the fix" no_row CVE-2026-1001
ok "versions: so does an equal one" no_row CVE-2026-1002
ok "versions: an older one does not" row CVE-2026-1003
ok "versions: with both versions" says "The release has a 1.2.1, and main 1.3"
ok "versions: a newer minor version that main does not have now is listed" row CVE-2026-1008
ok "versions: a commit that changes other shipped files is listed" row CVE-2026-1004
ok "versions: with what is there and what else it changes" says "v9.8.2 has these dependency versions or newer ones, and the commit also changes src/app.py"
ok "versions: so is one with a lock file that the release lacks" row CVE-2026-1005
ok "versions: a part of the project that the release does not have needs nothing" no_row CVE-2026-1006
ok "versions: a lock file that cannot be read is listed" row CVE-2026-1007
ok "versions: with the reason" says "Versions could not be compared: backend/requirements.lock has a line that is not a pinned version"
tool candidates 9.8 --all; ok "versions: --all gives them as the reason" says "v9.8.2 has these dependency versions or newer ones"

# With a record, on a line whose notes name none of the candidates.
recorded() { new; on_line; released "Something else"; g fetch -q origin; JUDGED="$(g rev-parse origin/main)"; record 9.8.2 "$JUDGED"; }
recorded; echo '[{"iid":109,"state":"opened"}]' > "$ST/issues_open.json"; tool candidates 9.8
ok "record: the list works" worked
for id in "#101" "#107" changelog.d/plain.security.md changelog.d/loose.fixed.md CVE-2026-0001; do ok "record: $id was passed over" no_row "$id"; done
ok "record: an open security issue is listed" row "#109"
ok "record: what is left out is counted by kind" says "for 5 security candidate(s) and 3 bug fix(es), which earlier patches passed over"
ok "record: the list counts what it shows" says "1 security candidate(s), 0 bug fix(es)."
tool candidates 9.8 --all; ok "record: --all lists it" says "- #101 title of 101 (passed over)"
ok "record: bug fixes too" says "- #107 title of 107 (passed over)"
tool candidates 9.8 --json; ok "record: --json has a passed over row" field "#101" passed_over true
ok "record: and an open one, which is not" field "#109" passed_over false
later "docs: mention it (#107)"; merged_later "fix: the rest (#101)"; tool candidates 9.8
ok "record: a new commit that names an old issue brings it back" row "#107"
ok "record: also one written before the judged commit and merged after it" row "#101"
ok "record: and nothing else" no_row changelog.d/loose.fixed.md
ok "record: with the commit that did it" says "fix: the rest (#101)"
tool candidates 9.8 --json; ok "record: which --json calls new" field "#101" new true
recorded; closed 101 2999-01-01; tool candidates 9.8; ok "record: a security issue closed since then is listed" row "#101"
closed 101 2000-01-01; TODAY="$(g log -1 --format=%cI "$BASE" | cut -c1-10)"
closed 104 "$TODAY"; tool candidates 9.8; ok "record: a closed security issue that no commit dates is listed" row "#104"
closed 101 "$TODAY"; echo '[{"action":"add","created_at":"2000-01-01","label":{"name":"security"}}]' > "$ST/label_events.json"
tool candidates 9.8; ok "record: a label from before does not make an issue new" no_row "#101"
echo '[{"action":"add","created_at":"2999-01-01","label":{"name":"security"}}]' > "$ST/label_events.json"
tool candidates 9.8; ok "record: a security label put on since then does" row "#101"
closed 101 "$TODAY" ',"updated_at":"2000-01-01"'; : > "$ST/calls"; tool candidates 9.8
ok "record: an issue not touched since then is not asked about" [ "$(grep -c resource_label_events "$ST/calls")" -eq 0 ]
echo '[{"iid":107,"state":"opened"},{"iid":109,"state":"opened"}]' > "$ST/issues_open.json"; tool candidates 9.8 --json
ok "record: a fix passed over is new once its open issue gets the label" field "#107" new true
ok "record: an open issue without a commit is not" field "#109" new false; rm "$ST/issues_open.json"
echo "[{\"iid\":9,\"merge_commit_sha\":\"$JUDGED\",\"description\":\"\"}]" > "$ST/mrs_labeled.json"; tool candidates 9.8
ok "record: a labeled merge request is judged by the label too" row "!9"
rm "$ST/mrs_labeled.json" "$ST/issues_security.json"
entry() { g checkout -q -B later origin/main; awk -v e="$1" '/^---/{print "### Security\n- " e "\n"} {print}' "$R/CHANGELOG.md" > "$W/c"
  cp "$W/c" "$R/CHANGELOG.md"; dated 2099-02-01 commit -qam "notes"; g push -q origin later:main; g checkout -q main; }
entry "Closes a hole (#101)"; tool candidates 9.8; ok "record: a judged fragment that became an entry is not new" no_row "#101"
entry "Another hole (#107)"; tool candidates 9.8; ok "record: a new Security entry is" row "#107"
recorded; record 9.8.1 "$BASE"; tool candidates 9.8; ok "record: an earlier patch's record leaves the later one's items in" row "#101"
ok "record: which is said" says "There is no record of v9.8.2 yet"
OTHER="$(g rev-parse 'v9.8.2^{commit}')"; later "after the tag"; AFTER="$(g rev-parse origin/main)"
bad_record() { # <description> <expected text>
  tool candidates 9.8; ok "record: $1 stops the run" failed; ok "record: $1 is named" says "$2"; ok "record: $1 gives no list" silent "## "
}
raw_record 'oops'; bad_record "a file that is not JSON" "is not JSON"
raw_record "{\"9.8\": {\"patch\": \"9.8.2\", \"main\": \"${JUDGED:0:12}\"}}"; bad_record "a short SHA" "is malformed"
raw_record "{\"9.7\": {\"patch\": \"9.8.2\", \"main\": \"$JUDGED\"}}"; bad_record "a mistake in another line's record" "is malformed"
record 9.8.2 "$OTHER"; bad_record "a commit that is not on main" "is not on main"
record 9.8.2 "$(printf 'a%.0s' {1..40})"; bad_record "a commit that does not exist" "is not on main"
record 9.8.2 "$AFTER"; bad_record "a commit newer than the patch" "cannot have been judged against it"
record 9.8.3 "$JUDGED"; bad_record "a patch that is not released" "the last stable tag of 9.8 is v9.8.2"

# A row shows the commits that look like the fix and counts the rest.
new; later "docs: write about it (#101)" docs/x.md; later "test: cover it (#101)" backend/tests/test_x.py; tool candidates 9.8
ok "a row shows its fix" says "fix: close a hole (#101)"; ok "not what only mentions the issue" silent "docs: write about it"
ok "which it counts" says "and 2 more commit(s) that only mention it"
tool candidates 9.8 --all; ok "--all shows every commit" says "docs: write about it (#101)"
closed 110 2999-01-01; later "docs: only this (#110)" docs/x.md; tool candidates 9.8
ok "a row where none looks like the fix shows them all" says "docs: only this (#110)"

# ─── Status: which stage comes next ──────────────────────────────────────────
status_is() { # <description> <stage>  — and it writes nothing, not even a fetch
  local cfg after; BEFORE="$(refs)"; : > "$ST/calls"; cfg="$(cat "$R/.git/config"; ls "$R/.git/FETCH_HEAD" 2>/dev/null || true)"
  line --status
  after="$(cat "$R/.git/config"; ls "$R/.git/FETCH_HEAD" 2>/dev/null || true)"
  ok "status: $1" grep -qx "stage: $2" <<<"$OUT"
  ok "status writes nothing ($1)" no_writes
  ok "not even to the clone's own files ($1)" [ "$cfg" = "$after" ]
}
ready() { g config branch.chore/release-9.8.2.visibanPatchReady "$(g rev-parse chore/release-9.8.2)"; }
tagged() { # <tag> <pipeline status> <guard status>  — what GitLab holds about a tag
  echo "[{\"id\":8,\"sha\":\"$(g rev-parse "$1^{commit}")\",\"status\":\"$2\"}]" > "$ST/tag_pipelines.json"
  echo "[{\"name\":\"release-main-pipeline-guard\",\"status\":\"$3\"}]" > "$ST/tag_jobs.json"
}
finished() { tagged "$1" success success; echo "[{\"tag_name\":\"$1\"}]" > "$ST/releases.json"; }
port() { # <tag> <base>  — main with that patch's docs version and changelog section
  g checkout -q -B port "$2"
  sed -i.bak "s/\(slug: 'v9.8'.*tag: '\)[^']*/\1$1/" "$R/docs-site/docs-versions.mjs"; rm "$R/docs-site/docs-versions.mjs.bak"
  grep -q "^## \[${1#v}\]" "$R/CHANGELOG.md" || printf '\n## [%s] — 2000-01-04\n' "${1#v}" >> "$R/CHANGELOG.md"
  g commit -qam "port $1" --allow-empty; g push -q origin port:main; g checkout -q main
}
base_new() { new; finished v9.8.1; port v9.8.1 origin/main; }
new; finished v9.8.1; status_is "the newest patch is not ported" docs
base_new; status_is "no patch branch, fixes waiting on main" patch
base_new; g branch -q chore/release-9.8.2 v9.8.1; g config branch.chore/release-9.8.2.visibanPatchReady "$BASE"
status_is "a branch with nothing on it" patch
base_new; patch; status_is "a branch that /patch has not finished" patch
ready; g config branch.chore/release-9.8.2.visibanPatchMain "$(g rev-parse origin/main)"
status_is "a finished branch" prepare
ok "main has not moved, so nothing is said about it" silent "/patch judged"
g config --unset branch.chore/release-9.8.2.visibanPatchMain; status_is "a finished branch with no record of main" prepare
ok "which is said" says "which main /patch judged is not recorded"
g config branch.chore/release-9.8.2.visibanPatchMain "$(g rev-parse 'origin/main~1')"; status_is "main moved after /patch" prepare
ok "and how far is said" says "main has 1 commits since /patch judged it; run patch-line.py candidates 9.8"
ok "it names the worktree" says "worktree: "
g commit -q --allow-empty -m more; status_is "a commit added after /patch finished" patch
base_new; patch; line; HEAD_SHA="$(g rev-parse HEAD)"; status_is "a prepared branch" push
g config branch.chore/release-9.8.2.visibanPatchMain "$(g rev-parse 'origin/main~2')"; status_is "prepared, and main moved" push
ok "and it is said before the push" says "main has 2 commits since /patch judged it"
line --push; status_is "pushed, with no merge request" push
mr() { echo "[{\"iid\":77,\"state\":\"$1\",\"sha\":\"$2\"}]" > "$ST/mrs_branch.json"; }
pipe() { # <pipeline status> <job status>
  echo "{\"head_pipeline\":{\"id\":6,\"sha\":\"$HEAD_SHA\",\"status\":\"$1\"}}" > "$ST/mr.json"
  echo "[{\"name\":\"lint\",\"status\":\"$2\"}]" > "$ST/status_jobs.json"
}
mr opened "$HEAD_SHA"; echo '{"head_pipeline":null}' > "$ST/mr.json"; status_is "no pipeline yet" pipeline
pipe running running; status_is "a running pipeline" pipeline
pipe success failed; status_is "a failed job that the pipeline allows" pipeline-failed
ok "which is named" says "lint"
pipe success success; status_is "a green merge request" merge
pipe skipped success; line --status; ok "status: an unexpected pipeline state stops it" failed
ok "with no stage" silent "stage: "
pipe success success; touch "$ST/api_fail"; line --status; rm "$ST/api_fail"; ok "status: a GitLab error stops it" failed
ok "with no stage (GitLab)" silent "stage: "
mr merged "$HEAD_SHA"; line --status; ok "status: merged without the commit in release/9.8 stops" says "was it squashed or rebased"
git -C "$W/origin.git" update-ref refs/heads/release/9.8 "$HEAD_SHA"; branch_json true false false
status_is "a merged merge request" tag
# The refused tag was deleted: its pipeline stays, next to the one of the finished v9.8.1.
KEPT="$(cat "$ST/tag_pipelines.json")"
echo "${KEPT%]},{\"id\":9,\"sha\":\"$HEAD_SHA\",\"status\":\"failed\"}]" > "$ST/tag_pipelines.json"
echo '[{"name":"release-main-pipeline-guard","status":"failed"}]' > "$ST/refused_jobs.json"
status_is "a merged request whose tag was refused and deleted" refused
ok "which points at the recovery (deleted tag)" says "Recovering a refused patch release"
echo "$KEPT" > "$ST/tag_pipelines.json"
# The branch is gone from both sides, as after a merge and `wt prune`.
g checkout -q main
git -C "$W/origin.git" update-ref -d refs/heads/chore/release-9.8.2; g branch -q -D chore/release-9.8.2; g fetch -q --prune origin
line --status; ok "status: merged, untagged, branch gone stops" says "git branch chore/release-9.8.2 $HEAD_SHA"
ok "naming the request" says "!77 is merged"
ok "with no stage (branch gone)" silent "stage: "
echo '[]' > "$ST/mrs_branch.json"; line --status
ok "status: a moved release branch with no request stops" says "has changes that are not in v9.8.1"
ok "with no stage (moved line)" silent "stage: "
mr merged "$HEAD_SHA"; g branch -q chore/release-9.8.2 "$HEAD_SHA"; g checkout -q chore/release-9.8.2
status_is "the restored branch" tag
g checkout -q main; g tag v9.8.2 "$HEAD_SHA"; g push -q origin v9.8.2
rm "$ST/releases.json"
tagged v9.8.2 running running; status_is "the tag pipeline is running, and no next patch is begun" tag-pipeline
tagged v9.8.2 failed failed; status_is "a refused tag" refused
ok "which points at the recovery" says "Recovering a refused patch release"
ok "and names the refused number" says "version: 9.8.2"
ok "and proposes no later one" silent "9.8.3"
tagged v9.8.2 failed skipped; status_is "a guard that never ran" refused
tagged v9.8.2 failed success; status_is "a publish job that failed" tag-failed
tagged v9.8.2 success success; status_is "no GitLab Release" release
finished v9.8.2; status_is "published, not ported" docs
ok "of the patch just tagged, although its branch is still there" says "previous: v9.8.2"
# GitLab makes the pipeline a moment after the tag.
ago() { python3 -c 'import datetime, sys; print((datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=int(sys.argv[1]))).isoformat().replace("+00:00", "Z"))' "$1"; }
made() { echo "[{\"tag_name\":\"v9.8.2\",\"created_at\":\"$(ago "$1")\"},{\"tag_name\":\"v9.8.1\",\"created_at\":\"$(ago 0)\"}]" > "$ST/releases.json"; }
no_pipeline() { # <description> <expected text>
  line --status; ok "status: $1 stops it" failed; ok "status: $1 says so" says "$2"; ok "with no stage ($1)" silent "stage: "
}
echo '[]' > "$ST/tag_pipelines.json"; made 1; status_is "a tag just made, with no pipeline yet" tag-pipeline
ok "which is not called published" says "GitLab lists no tag pipeline for v9.8.2 yet"
made 60; no_pipeline "a tag that never got a pipeline" "Likely causes:"
echo "{\"created_at\":\"$(ago 2)\"}" > "$ST/new_tag.json"; rm "$ST/releases.json"; status_is "an annotated tag just made, with no release" tag-pipeline
echo '{"created_at":null}' > "$ST/new_tag.json"; no_pipeline "a tag of unknown age" "no usable time for the tag"
made -600; no_pipeline "a time that is still to come" "no usable time for the tag"
finished v9.8.2; touch "$ST/fail_on"; echo releases > "$ST/fail_on"; line --status; rm "$ST/fail_on"
ok "status: releases that cannot be read stop it" failed
g branch -q -D chore/release-9.8.2
port v9.8.2 origin/main; status_is "finished, with fixes still only on main" patch
ok "and no record, which is said" says "There is no record of what an earlier patch of 9.8 was judged against"
new; on_line; released "Something else"; finished v9.8.2; JUDGED="$(g rev-parse origin/main)"; port v9.8.2 origin/main
record 9.8.2 "$JUDGED"; status_is "nothing new since the recorded commit" done
ok "with what was passed over" says "for 5 security candidate(s) and 3 bug fix(es), which earlier patches passed over"
ok "and no open issue" says "0 security issue(s) are open"
echo '[{"iid":109,"state":"opened"}]' > "$ST/issues_open.json"; status_is "an open security issue alone" done
ok "which is mentioned" says "1 security issue(s) are open"
later "fix: more of it (#107)"; status_is "something new" patch
ok "counting only that" says "1 new candidate(s) are not on the line"
ok "and still the open issue" says "1 security issue(s) are open"
# main holds nothing but the line and its port.
rm "$ST/issues_open.json"
g checkout -q -B clean v9.8.2; git -C "$W/origin.git" update-ref refs/heads/main "$(g rev-parse v9.8.2)"; g fetch -q origin
port v9.8.2 v9.8.2; status_is "finished, with nothing new to patch" done

new; tagged v9.9.0 failed failed; tool status 9.9
ok "status: a refused X.Y.0" grep -qx "stage: refused" <<<"$OUT"
ok "which may be fixed forward" says "An X.Y.0 can be fixed forward"
ok "and is not sent to the patch recipe" silent "Recovering a refused patch release"

# ─── The port to main ────────────────────────────────────────────────────────
new; g checkout -q -b docs/port origin/main
sealed bash "$ROOT/scripts/release.sh" --line 9.9 --docs
ok "a line whose newest release is X.Y.0 has nothing to port" says "there is nothing to port"
new; patch; echo "A repair, [see](docs/index.md#nowhere) (#106)" > "$R/changelog.d/106.fixed.md"; g commit -qam "a link"
line; g tag v9.8.2; g push -q origin v9.8.2; g checkout -q -b docs/port origin/main
# main has moved on: a newer line's section sits above this line's.
awk '/^## \[9.8.1\]/{print "## [9.9.0] — 2000-01-03\n\n- Newer.\n"} {print}' "$R/CHANGELOG.md" > "$W/c"; cp "$W/c" "$R/CHANGELOG.md"
echo 'A correction by hand' >> "$R/docs-site/src/content/docs/v9.8/index.md"
g commit -qam "newer section"; HEADS="$(origin_refs)"; : > "$ST/node"; JUDGED="$(g rev-parse origin/main)"
unported() { ok "the port refuses $1" failed; ok "and says why ($1)" says "$2"; ok "before it changes anything ($1)" [ -z "$(cat "$ST/node"; g status --porcelain)" ]; }
line --docs; unported "an unknown judged commit" "it is not known which commit of main v9.8.2 was judged against"
ok "and names the argument" says "--docs --judged <SHA>"
line --docs --judged origin/main; unported "a judged commit that is not a SHA" "is not a commit in this clone"
line --docs --judged="$(g rev-parse 'v9.8.2^{commit}')"; unported "a judged commit that is not on main" "is not on main"
line --push --judged "$JUDGED"; ok "--judged is for --docs alone" [ "$RC" -eq 2 ]
line --docs --judged=; ok "and needs a value" [ "$RC" -eq 2 ]
g config branch.chore/release-9.8.2.visibanPatchMain "${JUDGED:0:12}"
touch "$ST/stale"; line --docs; rm "$ST/stale"
ok "a snapshot that still pins the old release is refused" says "does not say 'APP_VERSION=v9.8.2'"
g checkout -q -- .; touch "$ST/stale_upgrade"; line --docs; rm "$ST/stale_upgrade"
ok "and so is one whose zero-downtime page does" says "still pins another release than v9.8.2"
g checkout -q -- .; line --docs
ok "the port works" worked
ok "it prints the lines the rebuild removed, not only the commits" says "    -A correction by hand"
ok "and names the page" says "  docs-site/src/content/docs/v9.8/index.md:"
ok "it names a changelog link that does not resolve on main" says "docs/index.md#nowhere: no such anchor"
ok "it rebuilds the snapshot from the patch tag" grep -qx "node scripts/snapshot-from-tag.mjs v9.8.2 v9.8 --replace" "$ST/node"
ok "the snapshot's banner names the patch" grep -q '\*\*9.8.2\*\* is the current stable release' "$R/docs-site/src/content/docs/v9.8/index.md"
ok "docs-versions.mjs has the patch tag for that line only" \
  [ "$(grep -o "tag: 'v[^']*'" "$R/docs-site/docs-versions.mjs" | tr '\n' ' ')" = "tag: 'v9.9.0' tag: 'v9.8.2' " ]
ok "the changelog section lands above the previous patch" \
  [ "$(grep -o '^## \[[^]]*' "$R/CHANGELOG.md" | tr '\n' ' ')" = "## [Unreleased ## [9.9.0 ## [9.8.2 ## [9.8.1 " ]
ok "the record is the version and the full SHA, and nothing else" \
  [ "$(tr -d ' \n' < "$R/scripts/patch-records.json")" = "{\"9.8\":{\"patch\":\"9.8.2\",\"main\":\"$JUDGED\"}}" ]
ok "the port commits and pushes nothing" [ "$(origin_refs)" = "$HEADS" ]
line --docs; ok "the port refuses a dirty tree" says "working tree is not clean"
git clone -q --depth 1 --no-single-branch "file://$W/origin.git" "$W/shallow"; git -C "$W/shallow" fetch -q --depth 1 --tags
git -C "$W/shallow" checkout -q -b docs/port origin/main; KEEP="$R"; R="$W/shallow"; : > "$ST/node"
line --docs; ok "the port refuses a shallow clone" says "this clone is shallow"
ok "before it rebuilds anything" [ ! -s "$ST/node" ]
R="$KEEP"
g checkout -q -- .; g config --unset branch.chore/release-9.8.2.visibanPatchMain
echo "{\"9.10\": {\"patch\": \"9.10.1\", \"main\": \"$BASE\"}}" > "$R/scripts/patch-records.json"; g add -A; g commit -qm "another line"
line --docs --judged "$JUDGED"; ok "the port takes the judged commit as an argument" worked
ok "and keeps the other lines' records" [ "$(grep -c '"main": ' "$R/scripts/patch-records.json")" -eq 2 ]
g add -A; g commit -qm port; g checkout -q main; line --docs; ok "the port refuses to run on main" says "run this on a new branch"

echo "release-line.test.sh: ${pass} passed, ${fail} failed"
[ "$fail" -eq 0 ]
