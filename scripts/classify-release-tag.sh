#!/usr/bin/env bash
# scripts/classify-release-tag.sh — single source of truth for whether a
# release tag is "stable" (gets the :latest/:MAJOR.MINOR registry aliases) or
# "pre-release" (gets neither — only its own exact :<tag>), and which of the
# two aliases a stable tag may move.
#
# Extracted after a 2026-10 incident: backend-manifest/frontend-manifest's
# TAGS_ARG defaulted to "latest" unconditionally, with the stable/pre-release
# regex only gating whether :MAJOR.MINOR was ALSO added on top of it — so
# every alpha/beta/rc tag silently re-pointed backend:latest/frontend:latest
# (on both the GitLab registry and GHCR) at that pre-release build, from
# v1.2.0-alpha.1 through v1.2.0-alpha.3 (about three days) before anyone
# noticed. This is the second time this exact bug shape has hit this repo —
# #1270 already fixed it once for the docs job's version resolution (see
# resolve-docs-version.sh). Extracting it here means the two real call sites
# (backend-manifest/frontend-manifest, and scripts/release.sh's pre-tag
# intent printout) share one classifier instead of two copies of the same
# regex that can silently drift apart again — and gives it one place to carry
# a --self-test.
#
# A "stable" tag matches ^v[0-9]+\.[0-9]+\.[0-9]+$ exactly (no pre-release
# suffix) — the same classifier resolve-docs-version.sh (used by docs-build) and
# scripts/release.sh's own VERSION handling already use.
#
# Aliases never move backwards (#3625). A stable tag gets `latest` only when no
# higher stable tag exists, and `MAJOR.MINOR` only when no higher patch of that
# minor exists: a patch release on a release/X.Y branch, or a re-run of an old
# tag's pipeline, would otherwise re-point :latest at an older release. Versions
# compare as numbers (v1.10.0 is above v1.9.9).
#
# The tags are read from the remote with `git ls-remote`, never from the clone:
# a CI checkout is shallow and carries only its own tag, and nothing in it says
# that the others are missing, so a local list would read as "this is the
# newest". A list that cannot be read is an error, not an answer.
#
# Usage:
#   scripts/classify-release-tag.sh <tag>
#   scripts/classify-release-tag.sh --stable <tag>
#   scripts/classify-release-tag.sh --self-test
#
# With a tag, prints two lines to stdout. An unparseable or non-release string
# is simply reported non-stable, not errored:
#   STABLE=true|false
#   ALIASES=latest,<MAJOR.MINOR>   stable, and the newest stable release
#   ALIASES=<MAJOR.MINOR>          stable, newest patch of an older minor
#   ALIASES=                       stable but superseded in its own minor, or
#                                  not stable
# STABLE says nothing about "newest": a patch on an older line is stable.
#
# Exits 1 with nothing on stdout when the tag is stable and the tags cannot be
# read, or (in that tag's own pipeline, CI_COMMIT_TAG) do not include it. So a
# caller must check the exit status, not only parse the output. A non-stable tag
# needs no tag list and always exits 0.
#
# --stable prints only the STABLE line, reads no tags and always exits 0.
#
# Overrides:
#   RELEASE_REMOTE           remote to read the tags from (default origin; the
#                            same variable scripts/release.sh uses)
#   CLASSIFY_RETRY_SECONDS   wait between the three attempts (default 10)
#
# --self-test proves the classification against a battery of tags (including
# the exact alpha/beta/rc shapes this repo's release.sh produces) and the alias
# rule against throwaway local repositories, and exits 0/1. Touches nothing in
# this repository.

set -eu

is_stable() {
  # Whole-string match: `grep` would accept a stable line inside a longer value.
  [[ "$1" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
}

stable_line() {
  if is_stable "$1"; then echo "STABLE=true"; else echo "STABLE=false"; fi
}

# Every v* tag name on the remote, one per line. Three attempts: one refused
# connection must not fail a release.
remote_tags() {
  local attempt=1 out
  until out="$(git ls-remote --tags --refs "${RELEASE_REMOTE:-origin}" 'refs/tags/v*')"; do
    if [ "$attempt" -ge 3 ]; then
      return 1
    fi
    echo "classify-release-tag.sh: reading the remote tags failed (attempt $attempt of 3); retrying" >&2
    attempt=$((attempt + 1))
    sleep "${CLASSIFY_RETRY_SECONDS:-10}"
  done
  sed -n 's|^.*[[:space:]]refs/tags/||p' <<<"$out"
}

# aliases_for <stable tag> <tag list>
aliases_for() {
  local tag="$1" t major minor patch a b c latest=true line=true
  IFS=. read -r major minor patch <<<"${tag#v}"
  while IFS= read -r t; do
    is_stable "$t" || continue
    IFS=. read -r a b c <<<"${t#v}"
    # 10#: a leading zero would otherwise read as octal.
    if ((10#$a > 10#$major || (10#$a == 10#$major && 10#$b > 10#$minor))); then
      latest=false
    elif ((10#$a == 10#$major && 10#$b == 10#$minor && 10#$c > 10#$patch)); then
      latest=false
      line=false
    fi
  done <<<"$2"
  if [ "$line" != true ]; then
    echo ""
  elif [ "$latest" = true ]; then
    echo "latest,${major}.${minor}"
  else
    echo "${major}.${minor}"
  fi
}

classify() {
  local tag="$1" tags
  if ! is_stable "$tag"; then
    echo "STABLE=false"
    echo "ALIASES="
    return 0
  fi
  if ! tags="$(remote_tags)"; then
    echo "ERROR: could not read the release tags, so it is unknown whether ${tag} is the newest release" >&2
    return 1
  fi
  if [ "${CI_COMMIT_TAG:-}" = "$tag" ] && ! grep -qxF -- "$tag" <<<"$tags"; then
    echo "ERROR: ${tag} is not among the tags of its own repository, so that list cannot be trusted" >&2
    return 1
  fi
  echo "STABLE=true"
  echo "ALIASES=$(aliases_for "$tag" "$tags")"
}

self_test() {
  echo "=== classify-release-tag.sh --self-test ==="
  local failures=0 tmp
  tmp="$(mktemp -d)"
  # This may run inside a real tag pipeline: its own tag is not in the fixtures.
  unset CI_COMMIT_TAG
  export CLASSIFY_RETRY_SECONDS=0

  remote() { # remote <name> <tag>...  — a repository with those tags, set as RELEASE_REMOTE
    local dir="$tmp/$1" t
    shift
    git init -q "$dir"
    git -C "$dir" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
    for t in "$@"; do git -C "$dir" tag "$t"; done
    export RELEASE_REMOTE="$dir"
  }

  check() { # check <tag> <want_stable> <want_aliases>
    local tag="$1" want_stable="$2" want_aliases="$3"
    local out stable aliases rc=0
    out="$(classify "$tag")" || rc=$?
    stable="$(sed -n 's/^STABLE=//p' <<<"$out")"
    aliases="$(sed -n 's/^ALIASES=//p' <<<"$out")"
    if [ "$rc" -eq 0 ] && [ "$stable" = "$want_stable" ] && [ "$aliases" = "$want_aliases" ] \
      && [ "$(stable_line "$tag")" = "STABLE=$want_stable" ]; then
      echo "OK: $tag -> STABLE=$stable ALIASES=$aliases"
    else
      echo "FAIL: $tag -> got rc=$rc STABLE=$stable ALIASES=$aliases, want STABLE=$want_stable ALIASES=$want_aliases"
      failures=$((failures + 1))
    fi
  }

  refuse() { # refuse <description> <tag>  — exit 1 and nothing on stdout
    local out rc=0
    out="$(classify "$2" 2>/dev/null)" || rc=$?
    if [ "$rc" -eq 1 ] && [ -z "$out" ]; then
      echo "OK: $1 -> refused"
    else
      echo "FAIL: $1 -> got rc=$rc and '$out', want exit 1 and no output"
      failures=$((failures + 1))
    fi
  }

  # A repository with no stable tag: the first release is the newest.
  remote empty v1.1.0-rc.1
  check "v1.1.0" "true" "latest,1.1"
  check "v2.0.0" "true" "latest,2.0"
  check "v10.20.30" "true" "latest,10.20"
  # The exact shapes scripts/release.sh produces (#1270 repro: these used to
  # all incorrectly get "latest" too).
  check "v1.2.0-alpha.1" "false" ""
  check "v1.2.0-alpha.3" "false" ""
  check "v1.2.0-beta.1" "false" ""
  check "v1.2.0-rc.1" "false" ""
  check "v1.2.0-rc.10" "false" ""
  # Malformed/partial — must not be misread as stable.
  check "v1.2" "false" ""
  check "v1.2.0.1" "false" ""
  check "1.2.0" "false" ""
  check "not-a-tag" "false" ""
  check "" "false" ""
  check $'v1.2.0\nx' "false" ""

  # Aliases never move backwards.
  remote lines v1.3.0 v1.3.1 v1.3.2 v1.4.0 v1.4.1 v1.5.0-rc.1 v1.9.9 v1.10.0 v1.10.0-rc.1 v2.0.0-alpha.1 vnext
  check "v1.10.0" "true" "latest,1.10"   # 1.10 is above 1.9; a higher pre-release does not count
  check "v1.10.1" "true" "latest,1.10"   # not tagged yet (release.sh asks before tagging)
  check "v2.0.0" "true" "latest,2.0"
  check "v1.9.9" "true" "1.9"
  check "v1.4.1" "true" "1.4"            # newest patch of an older minor
  check "v1.3.3" "true" "1.3"
  check "v1.4.0" "true" ""               # superseded inside its own minor
  check "v1.3.1" "true" ""
  check "v1.3.10" "true" "1.3"           # 10 is above 2
  check "v1.4.0-rc.1" "false" ""

  # Missing information is never "this is the newest".
  export CI_COMMIT_TAG=v1.4.1
  check "v1.4.1" "true" "1.4"
  export CI_COMMIT_TAG=v1.11.0
  refuse "a tag its own repository does not list" v1.11.0
  unset CI_COMMIT_TAG
  export RELEASE_REMOTE="$tmp/does-not-exist"
  refuse "an unreadable remote" v1.10.0
  check "v1.10.0-rc.1" "false" ""        # needs no tag list

  # The CI shape: a shallow single-tag clone sees one local tag, and must still
  # learn from its origin that a newer release exists.
  git clone -q --depth 1 --no-tags --branch v1.4.1 "file://$tmp/lines" "$tmp/shallow" 2>/dev/null
  unset RELEASE_REMOTE
  local here="$PWD"
  cd "$tmp/shallow"
  check "v1.4.1" "true" "1.4"
  cd "$here"

  rm -rf "$tmp"
  if [ "$failures" -eq 0 ]; then
    echo "=== classify-release-tag.sh --self-test: PASSED ==="
    return 0
  fi
  echo "=== classify-release-tag.sh --self-test: FAILED ($failures) ==="
  return 1
}

usage() {
  echo "Usage: $0 <tag> | --stable <tag> | --self-test" >&2
  exit 2
}

case "${1:-}" in
  --self-test) self_test ;;
  --stable)
    [ "$#" -eq 2 ] || usage
    stable_line "$2"
    ;;
  "") usage ;;
  *) classify "$1" ;;
esac
