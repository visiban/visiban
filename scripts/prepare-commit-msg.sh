#!/bin/sh
# scripts/prepare-commit-msg.sh - tie a commit to the Claude Code session that made it
# (#3152, ported from macrodream/blueprint#500). The managed prepare-commit-msg hook that
# scripts/setup-hooks.sh installs calls this with git's arguments.
#
# Adds two trailers when $CLAUDE_CODE_SESSION_ID is set and the cost ledger is on
# (`scripts/cost-ledger enabled`):
#   Claude-Session: <session id>
#   Claude-Host: <opaque host id>     (8 random hex from `secrets`, never the hostname: this repo is public)
# `post-mr-cost.py --sweep` reads them from an MR's commits to find the session whose transcript
# holds the MR's cost, and the `cost-record-gaps` CI report prints the host ids so an owner knows
# which machine has to sweep. It is a git hook, not a Claude Code hook, so it fires wherever git runs:
# the CLI, Desktop, Remote Control, subagents in worktrees.
#
# Never adds a trailer that is already there (amend, rebase, cherry-pick keep the first session),
# never touches the merge and squash messages git generates, and never fails a commit: every
# problem exits 0 and the commit goes ahead without trailers.
msg_file="${1:-}"
source_kind="${2:-}"
case "$source_kind" in merge|squash) exit 0 ;; esac
sid="${CLAUDE_CODE_SESSION_ID:-}"
[ -n "$sid" ] || exit 0
# A session id is a uuid-like token; anything else is not written into history.
case "$sid" in *[!0-9A-Za-z_-]*) exit 0 ;; esac
[ "${#sid}" -le 128 ] || exit 0
[ -n "$msg_file" ] && [ -f "$msg_file" ] || exit 0
root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
[ -f "$root/scripts/cost-ledger" ] || exit 0
python3 "$root/scripts/cost-ledger" enabled >/dev/null 2>&1 || exit 0
host="$(python3 "$root/scripts/cost-ledger" host-id 2>/dev/null)" || exit 0
case "$host" in ????????) ;; *) exit 0 ;; esac
case "$host" in *[!0-9a-f]*) exit 0 ;; esac
git interpret-trailers --in-place --if-exists doNothing \
  --trailer "Claude-Session: $sid" --trailer "Claude-Host: $host" "$msg_file" 2>/dev/null || true
exit 0
