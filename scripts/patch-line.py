#!/usr/bin/env python3
"""Facts about a release line, for `/patch` and `scripts/release.sh --line` (#3640).

Read-only against the forge: every GitLab call is a `glab api` GET. The only
command that writes is `port`, and it edits three files in the working tree.

    patch-line.py next <X.Y>                 previous tag and next version, tab-separated
    patch-line.py candidates <X.Y> [--all] [--json]
                                             what a patch could contain, without what an earlier one
                                             had or passed over; --all lists that too
    patch-line.py release-branch <X.Y> <prev-tag>
                                             check the branch and tag; print the branch tip
    patch-line.py public-refs                refuse confidential issue numbers in stdin
    patch-line.py docs-deploy-check          refuse a .gitlab-ci.yml that deploys docs on a tag
    patch-line.py tag-jobs                   the CI jobs that a tag runs, here against main
    patch-line.py lock-changes <tag>         both lock files' changes since the tag; refuses a Playwright
                                             that does not match the CI image
    patch-line.py status <X.Y>               which stage of the patch comes next; writes nothing
    patch-line.py open-mr <X.Y> <version>    the open release merge request's number, or nothing
    patch-line.py mr-ready <tag> <head>      the merged, green release merge request's number
    patch-line.py judged <X.Y> <tag> <sha>   the full, checked main commit that a patch was judged
                                             against; an empty <sha> means the one /patch recorded
    patch-line.py port <X.Y> <tag> <sha>     docs-versions.mjs, CHANGELOG.md and the record of <sha>,
                                             on a main branch
    patch-line.py --self-test

Fail closed: a git or tracker error, an answer of the wrong shape, or a local
clone that is behind the remote exits 1 with nothing on stdout. "Could not look"
never reads as "nothing there", so a partial candidate list is never printed.

The remote is `origin`, or RELEASE_REMOTE, as in scripts/release.sh. The tags are
read from it with `git ls-remote`, because a clone does not know what it lacks.
"""
from __future__ import annotations

import datetime
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
from pathlib import Path

SECURITY_LABELS = ("security", "security::deferred")
ON_LINE, NOT_ON_LINE, CANNOT_TELL = "on the line", "not on the line", "cannot tell"
_LINE = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)")
_STABLE = re.compile(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
# One trailer may name several commits: "picked from commits A, B and C".
_PICKED = re.compile(r"([^(\n]*)cherry[ -]picked from commits?:?\s+([0-9a-f]{7,40}\b(?:(?:\s*[,&+]\s*(?:and\s+)?|\s+and\s+)"
                     r"(?:commit\s+)?[0-9a-f]{7,40}\b)*)([^)\n]*)", re.I)
_REVERTS = re.compile(r"\breverts\s+commit\s+([0-9a-f]{7,40})\b", re.I)
_ADVISORY = re.compile(r"\b(?:CVE-\d{4}-\d{4,}|GHSA(?:-[0-9a-z]{4}){3})\b", re.I)
# The same ids as they appear in file names too. Their digits are not issue numbers.
_ADVISORY_ID = re.compile(r"(?<![0-9a-z])(?:(?:CVE|PYSEC)[-_]\d{4}[-_]\d+|GHSA(?:[-_][0-9a-z]{4}){3})(?![0-9a-z])", re.I)
# owner/repo#N is another project's number, unless it is this one's.
_REF = re.compile(r"(?<![&\w])([\w.-]+/[\w./-]+)?(?:[\w.-]*)#([1-9]\d{0,6})\b")
_REF_URL = re.compile(r"visiban/visiban(?:/-)?/(?:issues|work_items)/([1-9]\d*)", re.I)
_REF_WORD = re.compile(r"(?<![a-z])issues?[ _:#-]+([1-9]\d*)(?![0-9a-z])", re.I)
# In a file name, as in test_import_1234.py. Migration numbers start with a zero.
_REF_NAME = re.compile(r"(?<![0-9A-Za-z])[1-9]\d{2,6}(?![0-9A-Za-z])")
_FRAGMENT = re.compile(r"changelog\.d/([\w-]+)\.(?:added|changed|fixed|security)\.md")


class Stop(Exception):
    """Something could not be read, or is not as expected."""


def run(cmd: list[str], *, stdin: str | None = None, ok: tuple = (0,)) -> str:
    try:
        r = subprocess.run(cmd, input=stdin, capture_output=True, text=True, errors="replace")
    except OSError as exc:
        raise Stop(f"{cmd[0]} could not run: {exc}") from None
    if r.returncode not in ok:
        raise Stop(f"`{' '.join(cmd[:4])}` failed ({r.returncode}): {(r.stderr or r.stdout).strip()[:400]}")
    return r.stdout


def git(*args: str, **kw) -> str:
    return run(["git", *args], **kw)


def when(value: object) -> datetime.datetime:
    """A time as git or GitLab writes it. Anything else stops the run."""
    try:
        at = datetime.datetime.fromisoformat(re.sub(r"Z$", "+00:00", value))
    except (TypeError, ValueError):
        raise Stop(f"{value!r} is not a time") from None
    return at if at.tzinfo else at.replace(tzinfo=datetime.timezone.utc)


def api(path: str) -> object:
    """One GET. The body must be JSON."""
    out = run(["glab", "api", path])
    try:
        return json.loads(out)
    except ValueError:
        raise Stop(f"GitLab returned something that is not JSON for {path}") from None


def api_list(path: str) -> list[dict]:
    """Every page of a list. glab prints one array after another."""
    out, items, pos = run(["glab", "api", "--paginate", path]).strip(), [], 0
    if not out:
        raise Stop(f"GitLab returned nothing for {path}")
    decoder = json.JSONDecoder()
    while pos < len(out):
        try:
            page, pos = decoder.raw_decode(out, pos)
        except ValueError:
            raise Stop(f"GitLab returned something that is not JSON for {path}") from None
        if not isinstance(page, list) or not all(isinstance(i, dict) for i in page):
            raise Stop(f"GitLab did not return a list for {path}")
        items += page
        while pos < len(out) and out[pos].isspace():
            pos += 1
    return items


def api_object(path: str) -> dict:
    data = api(path)
    if not isinstance(data, dict):
        raise Stop(f"GitLab did not return an object for {path}")
    return data


# ─── The line ────────────────────────────────────────────────────────────────


def remote() -> str:
    return os.environ.get("RELEASE_REMOTE") or "origin"


def remote_refs(*patterns: str) -> dict[str, str]:
    refs = {}
    for row in git("ls-remote", remote(), *patterns).splitlines():
        sha, _, name = row.partition("\t")
        refs[name] = sha
    return refs


def check_line(line: str) -> str:
    if not _LINE.fullmatch(line):
        raise Stop(f"{line!r} is not a release line; expected X.Y, for example 1.3")
    return line


def newest_stable(line: str, tags) -> tuple[str, int] | None:
    """The highest vX.Y.Z of the line, compared as numbers. Pre-releases never match."""
    best = None
    for tag in tags:
        m = _STABLE.fullmatch(tag)
        if m and f"{m[1]}.{m[2]}" == line and (best is None or int(m[3]) > best[1]):
            best = (tag, int(m[3]))
    return best


def line_tag(line: str) -> tuple[str, int]:
    """The line's newest stable tag, checked to be the same object here and on the remote."""
    check_line(line)
    refs = {n.removeprefix("refs/tags/"): s for n, s in remote_refs(f"refs/tags/v{line}.*").items()}
    best = newest_stable(line, refs)
    if best is None:
        raise Stop(f"no stable v{line}.* tag on {remote()}; a patch needs a release to start from")
    here = git("rev-parse", "--verify", "--quiet", f"refs/tags/{best[0]}", ok=(0, 1)).strip()
    if here != refs[best[0]]:
        raise Stop(f"{best[0]} is {'different' if here else 'missing'} in this clone; run: git fetch {remote()} --tags")
    return best


def cmd_next(line: str) -> str:
    tag, patch = line_tag(line)
    return f"{tag}\t{line}.{patch + 1}"


def cmd_release_branch(line: str, prev: str) -> str:
    """The same reading of the branch and tag that release-main-pipeline-guard makes later."""
    name = f"release/{check_line(line)}"
    if f"refs/heads/{name}" not in remote_refs(f"refs/heads/{name}"):
        raise Stop(f"{name} does not exist on {remote()}. Create it at v{line}.0 and protect it at once, for "
                   "Maintainers only (push and merge)")
    branch = api_object(f"projects/:id/repository/branches/{urllib.parse.quote(name, safe='')}")
    if not (branch.get("name") == name and branch.get("protected") is True
            and branch.get("developers_can_push") is False and branch.get("developers_can_merge") is False):
        raise Stop(f"{name} must be a protected branch that only Maintainers can push and merge to")
    tag = api_object(f"projects/:id/repository/tags/{urllib.parse.quote(prev, safe='')}")
    if tag.get("name") != prev or tag.get("protected") is not True:
        raise Stop(f"{prev} is not a protected tag, so the release guard would refuse a patch built on it")
    commit = git("rev-parse", "--verify", f"refs/tags/{prev}^{{commit}}").strip()
    if (tag.get("commit") or {}).get("id") != commit:
        raise Stop(f"{prev} points at another commit on GitLab than in this clone")
    tip = (branch.get("commit") or {}).get("id")
    if not isinstance(tip, str) or not re.fullmatch(r"[0-9a-f]{40}", tip):
        raise Stop(f"GitLab did not report the tip of {name}")
    return tip


# ─── What a patch could contain ──────────────────────────────────────────────


def refs_in(text: str) -> set[int]:
    """The numbers of this project's issues named in `text`."""
    text = _ADVISORY_ID.sub("x", text)
    found = {int(m[2]) for m in _REF.finditer(text) if m[1] is None or m[1].lower() == "visiban/visiban"}
    found |= {int(n) for rx in (_REF_URL, _REF_WORD) for n in rx.findall(text)}
    for slug in _FRAGMENT.findall(text):
        found |= {int(n) for n in re.findall(r"(?<![0-9A-Za-z])[1-9]\d+(?![0-9A-Za-z])", slug.replace("-", " "))}
    return found


def name_numbers(name: str) -> set[int]:
    """The bare numbers in a file name that may be issues."""
    return {int(n) for n in _REF_NAME.findall(_ADVISORY_ID.sub("x", name))}


def picked_from(message: str) -> dict[str, bool]:
    """The commits that cherry-pick trailers name -> whether the whole commit came.

    More text inside the parentheses ("..., the import part only)", "(partially cherry picked
    ...") says that it did not.
    """
    out: dict[str, bool] = {}
    for before, shas, more in _PICKED.findall(message):
        for sha in re.findall(r"\b[0-9a-f]{7,40}\b", shas, re.I):
            out[sha.lower()] = out.get(sha.lower(), False) or not (before.strip() or more.strip(" ."))
    return out


def commits(*rev: str) -> dict[str, dict]:
    """sha -> subject, message, files and changelog fragments, for a range without merges."""
    out = {}
    log = git("log", "--no-merges", "--format=%x1e%H%x1f%s%x1f%B%x1f", "--name-status", *rev)
    for chunk in log.split("\x1e")[1:]:
        sha, subject, body, files = chunk.split("\x1f", 3)
        rows = [row.split("\t") for row in files.split("\n") if "\t" in row]
        fragments = [r[-1] for r in rows if r[0][0] != "D" and r[-1].startswith("changelog.d/")
                     and r[-1].endswith(".security.md")]
        fixed = [r[-1] for r in rows if r[0][0] in "AR" and r[-1].startswith("changelog.d/")
                 and r[-1].endswith(".fixed.md")]
        out[sha] = {"subject": subject, "body": body, "fragments": fragments, "fixed": fixed,
                    "files": [name for r in rows for name in r[1:]]}
    return out


def patch_ids(shas) -> dict[str, str]:
    """sha -> patch-id. A commit with an empty diff has none and is left out."""
    if not shas:
        return {}
    diff = git("show", "--no-color", "--no-ext-diff", "--no-textconv", *shas)
    pairs = (row.split() for row in git("patch-id", "--stable", stdin=diff).splitlines())
    return {sha: pid for pid, sha in pairs}


# Files that are in no image, chart or compose install. Anything unknown counts as shipped.
_NOT_SHIPPED = re.compile(
    r"\.gitlab|\.claude/|docs/|docs-site/|changelog\.d/|[^/]+\.md$|(?:sonar-project\.properties|renovate\.json"
    r"|\.gitleaks\.toml|\.hadolint\.yaml|\.trivyignore\.yaml|\.gitignore|\.gitattributes)$|frontend/(?:e2e|ui-conventions)/"
    r"|(?:.*/)?(?:tests?/|test_[^/]*\.py$|[^/]*\.(?:test|spec)\.[jt]sx?$|(?:CLAUDE\.md|osv-scanner\.toml|\.coveragerc"
    r"|\.test_durations)$)"
    r"|scripts/(?:tests|fixtures|compat-baseline)/|scripts/(?:check|ci|sonar|cost|release|patch|pre-push|license"
    r"|pip-audit|npm-audit|osv|fuzz|kaizen|main[-_]red|wait-for)[^/]*$")
NO_SHIPPED_FILE, SONAR = "CI, tests, docs or tooling only", "Sonar findings"


def group(found: dict[str, dict]) -> str | None:
    """The group a candidate can be dismissed with, or None when it needs a decision of its own."""
    if not found:
        return None
    if all(c["files"] and all(_NOT_SHIPPED.match(f) for f in c["files"]) for c in found.values()):
        return NO_SHIPPED_FILE
    if all(re.search(r"\bsonar", c["subject"], re.I) for c in found.values()):
        return SONAR
    return None


_IMAGE_FILE = re.compile(r"(?:.*/)?Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|helm/visiban/values[^/]*\.yaml")


def repository_tags(text: str) -> set[str]:
    """`repository:tag` for each chart image: `tag:` is the next key, at the same indent.

    Line by line, not one regex: the optional blank and comment lines between the two backtracked exponentially.
    """
    out, pending = set(), None
    for line in text.split("\n"):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key = re.match(r"( *)(repository|tag):\s*[\"']?([^\s\"'#]*)", line)
        if key and key[2] == "tag" and pending and pending[0] == key[1]:
            out.add(f"{pending[1]}:{key[3]}")
        pending = (key[1], key[3]) if key and key[2] == "repository" and key[3] else None
    return out


def image_refs(name: str, text: str) -> set[str]:
    """The images that a Dockerfile, compose file or values file uses, without this project's own."""
    out, stages = set(), {"scratch"}
    if "Dockerfile" in name.rsplit("/", 1)[-1]:
        for ref, stage in re.findall(r"^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?", text, re.M | re.I):
            if ref not in stages:
                out.add(ref)
            stages.add(stage)
        out |= {ref for ref in re.findall(r"^COPY\s.*?--from=(\S+)", text, re.M | re.I) if ":" in ref}
    else:
        out |= set(re.findall(r"^ *(?:- )?image: *[\"']?([^\s\"'#]+)", text, re.M))
        out |= repository_tags(text)
    # ${BASE_REGISTRY}/ is the same registry on both sides.
    out = {re.sub(r"^\$\{?\w+\}?/", "", ref) for ref in out}
    return {ref for ref in out if "visiban/visiban/" not in ref}


def split_image(ref: str) -> tuple[str, str]:
    path, slash, last = ref.rpartition("/")
    name, colon, tag = last.partition(":")
    return path + slash + name, tag if colon else "(no tag)"


def base_images(line_rev: str, main_rev: str) -> list[dict]:
    """Per file and image: the tags on the line and on main."""
    seen: dict[tuple[str, str], dict[str, set]] = {}
    for side, rev in (("line", line_rev), ("main", main_rev)):
        any_here = False
        for name in git("ls-tree", "-r", "--name-only", rev).splitlines():
            if _IMAGE_FILE.fullmatch(name):
                for image, tag in map(split_image, image_refs(name, git("show", f"{rev}:{name}"))):
                    any_here = True
                    seen.setdefault((name, image), {"line": set(), "main": set()})[side].add(tag)
        if not any_here:
            raise Stop(f"no base image found in the Dockerfiles, compose files or chart of {rev[:9]}")
    return [{"file": f, "image": i, "line": sorted(t["line"]), "main": sorted(t["main"])}
            for (f, i), t in sorted(seen.items())]


def entries(changelog: str, heading: str | None = None) -> list[str]:
    """The entries under every heading, or under one, each on one line."""
    out, inside = [], heading is None
    for row in changelog.splitlines():
        if row.startswith("#"):
            inside = heading in (None, row.strip())
        elif inside and row.startswith("- "):
            out.append(row[2:].strip())
        elif inside and row.strip() not in ("", "---") and out:
            out[-1] += " " + row.strip()
    return out


def security_entries(changelog: str) -> list[str]:
    return entries(changelog, "### Security")


def fragment_entries(text: str) -> list[str]:
    """The entries of a changelog fragment, whose first line may lack its dash, as the notes have them."""
    return entries(text if text.startswith("- ") else f"- {text}")


# Issue numbers in parentheses, "(#12, #13)". They say what an entry is about only at its end or right after
# its bold title. Anywhere else, "the rest (#14) comes later", they may be a mention.
_NUMBERS = r"\s*\((?:#\d+(?:,?\s+)?)+\)"
_ABOUT = re.compile(_NUMBERS)
_ABOUT_ENTRY = re.compile(rf"^\*\*[^*]+\*\*(?:{_NUMBERS})+|(?:{_NUMBERS})+[\s.]*$")
# A sentence that names an advisory and does not say that it is fixed.
_UNFIXED_WORDS = (r"(?: \w+){0,2} (?:affect(?:ed|s)?|appl(?:y|icable)|fix(?:ed)?|patch(?:ed)?|address(?:ed)?|resolved?"
                  r"|reach(?:ed|able)?|exploitable|vulnerable|included?|cover(?:ed)?)\b")
_UNFIXED = re.compile(
    r"\b(?:still|yet|un(?:fixed|affected|patched|resolved)|remain(?:s|ing)?|await(?:s|ing)?|pending|planned|accepted|but not"
    r"|false positive|will be|waits? for)\b|\b(?:no|without an?)(?: \w+){0,2} (?:fix|patch|update|release)\b"
    rf"|(?:\b(?:not|cannot)|n['\u2019]t){_UNFIXED_WORDS}", re.I)


def unfixed_in(sentence: str) -> set[str]:
    """The advisories of a sentence that says that they are not fixed, or do not matter."""
    return {a.upper() for a in _ADVISORY.findall(sentence)} if _UNFIXED.search(sentence) else set()


def sentences(entry: str) -> list[str]:
    return re.split(r"(?<=[.;!?])\s+", entry.strip())


def about(entry: str) -> set[int]:
    """The issues that an entry of the release notes says it fixes."""
    found = " ".join(m[0] for m in _ABOUT_ENTRY.finditer(entry))
    return set() if unfixed_in(sentences(entry)[-1]) else refs_in(found)


def advisories(found: list[str]) -> set[str]:
    """The advisories that the entries name, without those that any of them calls unfixed."""
    unfixed = set().union(*(unfixed_in(s) for e in found for s in sentences(e)))
    return {a.upper() for e in found for a in _ADVISORY.findall(e)} - unfixed


def plain(entry: str) -> str:
    """An entry without its issue numbers, which a line's notes may leave out."""
    return " ".join(_ABOUT.sub("", entry).split()).rstrip(".")


def opening(entry: str) -> str:
    """What two versions of an entry are compared by. The end is often reworded for the line."""
    return plain(entry)[:100]


def issue_facts(numbers) -> dict[int, dict]:
    """number -> issue, in batches. A number the tracker does not return is absent."""
    out, todo = {}, sorted(numbers)
    for i in range(0, len(todo), 100):
        query = "&".join(f"iids[]={n}" for n in todo[i:i + 100])
        for issue in api_list(f"projects/:id/issues?scope=all&state=all&per_page=100&{query}"):
            if not isinstance(issue.get("iid"), int) or not isinstance(issue.get("confidential"), bool):
                raise Stop("GitLab returned an issue without its number or its confidential flag")
            out[issue["iid"]] = issue
    return out


NO_TRACE = "no trace of it on the line"


def on_line_state(found: dict[str, dict], number: int | None, line: dict[str, dict],
                  ids: dict[str, str], line_ids: dict[str, str], noted: str = "") -> tuple[str, str]:
    """Whether a fix is on the line, and the evidence. Without proof it is never `on the line`.

    `noted` says which released notes of the line have it. That is proof too, because a backport
    made by hand leaves no other, but not against a trailer or a revert that says otherwise.
    """
    if not found:
        return (ON_LINE, noted) if noted else (CANNOT_TELL, "no commit on main names it")
    trailers = [(p, whole, on) for on, c in line.items() for p, whole in picked_from(c["body"]).items()]
    reverts = {r.lower() for c in line.values() for r in _REVERTS.findall(c["body"])}
    titles = {t for c in line.values() for t in re.findall(r'^Revert "(.*)"$', c["subject"])}

    def undone(sha: str, commit: dict) -> bool:
        return commit["subject"] in titles or any(sha.startswith(r) for r in reverts)

    proof, part = {}, False
    for sha, c in found.items():
        picks = [on for p, whole, on in trailers if whole and sha.startswith(p)]
        same = [on for on, pid in line_ids.items() if ids.get(sha) == pid]
        if (picks or same) and (undone(sha, c) or any(undone(on, line[on]) for on in picks + same if on in line)):
            return CANNOT_TELL, "a commit on the line reverts it, so look whether it is still there"
        if picks:
            proof[sha] = "cherry-pick trailer"
        elif same:
            proof[sha] = "same patch-id"
        else:
            part = part or any(sha.startswith(p) for p, _, _ in trailers)
    if len(proof) == len(found):
        return ON_LINE, ", ".join(sorted(set(proof.values())))
    if part:
        return CANNOT_TELL, "a cherry-pick trailer names it with a restriction, so only a part of it may be on the line"
    subjects = {c["subject"] for c in found.values()}
    named = {on: c for on, c in line.items() if c["subject"] in subjects or (number and number in refs_in(c["body"]))}
    if noted:
        if any(undone(on, c) for on, c in named.items()):
            return CANNOT_TELL, "a commit on the line reverts it, so look whether it is still there"
        return ON_LINE, noted
    if proof:
        return CANNOT_TELL, f"{len(proof)} of {len(found)} commits are on the line"
    if named:
        return CANNOT_TELL, "a commit on the line names it, with no cherry-pick trailer or equal patch"
    return NOT_ON_LINE, NO_TRACE


# ─── Dependency versions that the line already has ───────────────────────────

_LOCK = re.compile(r"(?:.*/)?(?:package-lock\.json|requirements[\w-]*\.lock)")
# What a manifest asks for shows in the lock file next to it. A manifest without one cannot be judged.
_LOCK_OF = {"package.json": "package-lock.json", "requirements.txt": "requirements.lock"}
_DEPENDENCIES = {"dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides"}


def lock_versions(name: str, text: str) -> dict[str, str]:
    """Every package of a lock file -> its version. npm's are by install path. Stops on a line that is no pin."""
    out: dict[str, str] = {}
    if name.endswith(".json"):
        for path, entry in npm_packages(text).items():
            source = str(entry.get("resolved") or "")
            # A copy from elsewhere may differ under the same number, so its source is a part of its version.
            out[path] = str(entry["version"]) + ("" if source.startswith("https://registry.npmjs.org/") or not source else f" from {source}")
    else:
        for row in text.splitlines():
            if row[:1].strip() and row[0] != "#":
                pin = lock_pins(row)
                if not pin:
                    raise Stop(f"{name} has a line that is not a pinned version")
                for package, version in pin.items():
                    # Two pins of one package, for different platforms, are equal or cannot be compared.
                    out[package] = f"{out[package]} and {version}" if package in out else version
    if not out:
        raise Stop(f"{name} has no versions in it")
    return out


def same_or_newer(version: str, wanted: str, shipped: str | None = None) -> bool:
    """False when it cannot be told, also for a newer minor version: a fix may be in 1.21.1 and not in a 1.22.0
    that was cut before it. `shipped` is what main has now, which counts in any release series.
    """
    if version == wanted:
        return True
    if not all(re.fullmatch(r"\d+(?:\.\d+)*", v) for v in (version, wanted)):
        return False
    have, want = ([int(n) for n in v.split(".")] for v in (version, wanted))
    size = max(len(have), len(want), 2)
    have, want = (v + [0] * (size - len(v)) for v in (have, want))
    return have >= want and (have[:2] == want[:2] or version == shipped)


def behind(before: dict[str, str], after: dict[str, str], line: dict[str, str], tip: dict[str, str]) -> str:
    """Why the line may lack what a change of a lock file did, or "" when it has all of it.

    Every copy of a changed package on the line counts, also one that main has at another path or removed.
    """
    package = lambda path: path.rpartition("node_modules/")[2]  # noqa: E731
    changed = sorted(p for p in before.keys() | after.keys() if before.get(p) != after.get(p))
    if not changed:
        return "a lock file changed without a change of version"
    for name in sorted(set(map(package, changed))):
        wanted = [after[p] for p in changed if package(p) == name and p in after]
        here = {p: v for p, v in line.items() if package(p) == name}
        if wanted and not here:
            return f"the release has no {name} to compare with"
        for path, version in here.items():
            targets = [after[path]] if path in after else wanted
            if not targets or not all(same_or_newer(version, t, tip.get(path)) for t in targets):
                return f"the release has {name} {version}, and main {' and '.join(sorted(set(targets))) or 'removed it'}"
    return ""


def tip_versions(name: str, main: str) -> dict[str, str]:
    """A lock file as main has it now. One that cannot be read vouches for no version."""
    try:
        return lock_versions(name, git("show", f"{main}:{name}", ok=(0, 128)))
    except (Stop, ValueError, AttributeError, TypeError):
        return {}


def lock_state(found: dict[str, dict], tag: str, main: str, tag_files: set[str]) -> tuple[bool, str]:
    """Whether `tag` has every version that these commits moved to, and the reason either way.

    Commits that also change other shipped files are never held. The reason then names one of those files
    when the versions are there, and is empty when they are not.
    Versions at the tag are what was released, so no trailer or revert can say otherwise.
    """
    shipped = {sha: files for sha, c in found.items() if (files := [f for f in c["files"] if not _NOT_SHIPPED.match(f)])}
    in_dir = lambda name, other: name[:-len(Path(name).name)] + other  # noqa: E731
    locks = {sha: {f for f in files if _LOCK.fullmatch(f)} for sha, files in shipped.items()}
    if not any(locks.values()):
        return False, ""
    others = sorted({f for sha, files in shipped.items() for f in files
                     if f not in locks[sha] and in_dir(f, _LOCK_OF.get(Path(f).name, "")) not in locks[sha]})
    compared = False
    try:
        for sha, files in shipped.items():
            for name in (f for f in files if f not in others):
                # A part of the project that the release does not have at all has nothing to fix there.
                if not any(f.startswith(in_dir(name, "")) for f in tag_files):
                    continue
                before, after = (git("show", f"{rev}:{name}", ok=(0, 128)) for rev in (f"{sha}^", sha))
                if name in locks[sha]:
                    why = behind(*(lock_versions(name, text) for text in (before, after, git("show", f"{tag}:{name}", ok=(0, 128)))),
                                 tip_versions(name, main))
                    if why:
                        return False, "" if others else why
                    compared = True
                elif name.endswith("package.json") and len({json.dumps({k: v for k, v in json.loads(text).items() if k not in _DEPENDENCIES},
                                                                       sort_keys=True) for text in (before, after)}) > 1:
                    return False, f"{name} has changes other than dependencies"
    except (Stop, ValueError, AttributeError, TypeError) as exc:
        return False, "" if others else f"versions could not be compared: {exc}"
    if not compared:
        return False, ""
    has = f"{tag} has these dependency versions or newer ones"
    if others:
        more = f" and {len(others) - 1} more file(s)" if len(others) > 1 else ""
        return False, f"{has}, and the {'commit also changes' if len(shipped) == 1 else 'commits also change'} {others[0]}{more}"
    return True, has


# ─── What earlier patches had and passed over ────────────────────────────────

# On main: line -> its last patch, and the main commit that /patch judged for it. The repository
# is public, so nothing else may be in it: what a supported release lacks is not to be published.
RECORDS = "scripts/patch-records.json"
_SHA = re.compile(r"[0-9a-f]{40}")


def parse_records(text: str) -> dict[str, dict[str, str]]:
    def once(pairs: list) -> dict:
        if len(dict(pairs)) != len(pairs):
            raise Stop(f"{RECORDS} has the same key twice")
        return dict(pairs)

    def good(line: str, record: object) -> bool:
        if not (isinstance(record, dict) and record.keys() == {"patch", "main"} and all(isinstance(v, str) for v in record.values())):
            return False
        m = _STABLE.fullmatch("v" + record["patch"])
        return bool(m and f"{m[1]}.{m[2]}" == line and m[3] != "0" and _SHA.fullmatch(record["main"]))

    try:
        records = json.loads(text, object_pairs_hook=once)
    except ValueError:
        raise Stop(f"{RECORDS} is not JSON") from None
    if not isinstance(records, dict) or not all(good(*item) for item in records.items()):
        raise Stop(f'{RECORDS} is malformed. Each entry is "X.Y": {{"patch": "X.Y.Z", "main": "<full SHA>"}} and nothing else')
    return records


def commit_time(rev: str) -> datetime.datetime:
    return when(git("log", "-1", "--format=%cI", rev).strip())


def check_judged(sha: str, tag: str, main: str) -> None:
    """Stop unless `sha` can be what the patch `tag` was judged against: it would hide fixes otherwise."""
    if subprocess.run(["git", "cat-file", "-e", f"{sha}^{{commit}}"], capture_output=True).returncode or not is_ancestor(sha, main):
        raise Stop(f"{sha}, which {tag} is said to have been judged against, is not on main")
    if commit_time(sha) > commit_time(f"refs/tags/{tag}"):
        raise Stop(f"{sha[:9]} on main is newer than {tag}, so {tag} cannot have been judged against it")


def record_of(line: str, prev: str, main: str) -> dict[str, str] | None:
    """The record of the line as main has it. Only a line that has none gives None."""
    if not git("ls-tree", "--full-tree", "--name-only", main, "--", RECORDS).strip():
        return None
    record = parse_records(git("show", f"{main}:{RECORDS}")).get(line)
    if record is None:
        return None
    if int(record["patch"].rsplit(".", 1)[1]) > int(prev.rsplit(".", 1)[1]):
        raise Stop(f"{RECORDS} names {record['patch']}, and the last stable tag of {line} is {prev}")
    check_judged(record["main"], f"v{record['patch']}", main)
    return record


def assembled(start: str, end: str) -> set[str]:
    """The changelog fragments that a release turned into its notes.

    Their names tie an entry to an issue when the entry itself has no number. A fragment that was
    withdrawn goes in a commit that leaves CHANGELOG.md alone.
    """
    out = set()
    log = git("log", "--no-merges", "--no-renames", "--name-status", "--format=%x1e", f"{start}..{end}", "--", "changelog.d/", "CHANGELOG.md")
    for chunk in log.split("\x1e"):
        rows = [row.split("\t") for row in chunk.splitlines() if "\t" in row]
        if any(r[-1] == "CHANGELOG.md" for r in rows):
            out |= {r[-1] for r in rows if r[0] == "D"}
    return out


def released_notes(line: str, prev: str, main: str, record: dict[str, str] | None) -> list[dict]:
    """What the notes of each patch of the line name, newest first, and the commits on main since it was cut.

    The cut is main as it was when the tagged commit was made, or the judged commit when that is
    recorded. Reachability from there decides, so a branch that was merged later counts as later.
    """
    out, changelog = [], git("show", f"{prev}:CHANGELOG.md")
    for patch in range(int(prev.rsplit(".", 1)[1]), 0, -1):
        version = f"{line}.{patch}"
        text = section(changelog, version)
        found = entries(text)
        if not found:
            continue
        cut = record["main"] if record and record["patch"] == version else git(
            "rev-list", "-1", "--first-parent", f"--before={commit_time(f'refs/tags/v{version}').isoformat()}", main).strip()
        if not cut:
            raise Stop(f"main has no commit from before v{version}")
        fragments = assembled(f"v{line}.{patch - 1}", f"v{version}")
        out.append({"version": version, "numbers": set().union(*map(about, found), *map(refs_in, fragments)),
                    "security": set().union(*map(about, security_entries(text)),
                                            *(refs_in(f) for f in fragments if f.endswith(".security.md"))),
                    "names": fragments | advisories(found),
                    "texts": set(map(opening, found)), "whole": set(map(plain, found)), "at": commit_time(f"refs/tags/v{version}"), "later": set(git("rev-list", main, f"^{cut}").split())})
    return out


def noted_in(note: dict) -> str:
    return f"the {note['version']} release notes have it"


def in_notes(notes: list[dict], key: str, number: int | None, texts: list[str], shas, security: bool) -> tuple[str, str]:
    """Which released notes have a candidate, or why the ones that have it are not enough.

    `security` says that main's changelog has it as a security fix. Notes that name the number only
    under another heading can then be about another part of the issue.
    """
    for n in notes:
        text = key in n["names"] or (bool(texts) and n["texts"].issuperset(map(opening, texts)))
        if text or number in n["numbers"]:
            but = "a commit came to main later" if not n["later"].isdisjoint(shas) else (
                "not as a security fix, which it is on main" if security and not text and number not in n["security"] else "")
            what = noted_in(n)
            return ("", f". T{what[1:]}, but {but}") if but else (what, "")
    return "", ""


DIFFERS, CLOSED_LATER = "the security text on main differs from the release notes", "closed after the release"


def to_check(notes: list[dict], by_notes: str, released: datetime.datetime, texts: list[str], issue: dict | None) -> list[str]:
    """Why the evidence that a candidate is on the line may not cover all of it.

    Such a candidate is not new, so it is not listed. It is not left out in silence either. `by_notes`
    is the evidence when it is the release notes, and `texts` is what main says about a security fix.
    """
    out = []
    if by_notes:
        released = next(n["at"] for n in notes if by_notes == noted_in(n))
        if not set().union(*(n["whole"] for n in notes)).issuperset(map(plain, texts)):
            out.append(DIFFERS)
    if issue and issue.get("state") == "closed" and (not issue.get("closed_at") or when(issue["closed_at"]) > released):
        out.append(CLOSED_LATER)
    return out


def labeled_since(kind: str, item: dict, time: datetime.datetime) -> bool:
    """Whether a security label was put on after `time`. Triage can come long after the fix."""
    if item.get("updated_at") and when(item["updated_at"]) < time:
        return False
    return any(e.get("action") == "add" and (e.get("label") or {}).get("name") in SECURITY_LABELS and when(e.get("created_at")) >= time
               for e in api_list(f"projects/:id/{kind}/{item['iid']}/resource_label_events?per_page=100"))


def likely_fix(commit: dict) -> bool:
    """Whether a commit looks like the fix, and not like one that only mentions the issue. For display only."""
    return not all(_NOT_SHIPPED.match(f) for f in commit["files"]) and bool(
        commit["fragments"] or commit["fixed"] or _ADVISORY.search(commit["body"])
        or re.match(r"(?:fix|security|revert)\b", commit["subject"], re.I))


def collect(line: str) -> dict:
    if git("rev-parse", "--is-shallow-repository").strip() != "false":
        raise Stop("this clone is shallow, so its history cannot show what the line is missing. Use a full clone, "
                   f"or run: git fetch --unshallow {remote()}")
    prev, _ = line_tag(line)
    main_ref, branch_ref = "refs/heads/main", f"refs/heads/release/{line}"
    refs = remote_refs(main_ref, branch_ref)
    main = refs.get(main_ref)
    if not main:
        raise Stop(f"no main branch on {remote()}")
    tips = [prev] + ([refs[branch_ref]] if branch_ref in refs else [])
    for sha in [main, *tips[1:]]:
        have_commit(sha)
    base = git("merge-base", main, prev).strip()
    since = git("log", "-1", "--format=%cI", base).strip()
    on_main = commits(main, "--not", *tips)
    on_branch = commits(*tips, "--not", main)
    record = record_of(line, prev, main)
    notes = released_notes(line, prev, main, record)
    # By reachability: a commit written before the recorded one and merged after it is new.
    unseen = set(git("rev-list", main, f"^{record['main']}").split()) if record else set()
    # Earlier than any judging of that commit, so a doubt about a date ends in listing.
    judged_at = commit_time(record["main"]) if record else None

    found: dict[str, dict] = {}

    def add(key: str, signal: str, number: int | None = None, shas=(), text: str = "") -> None:
        c = found.setdefault(key, {"number": number, "signals": [], "commits": set(), "text": text,
                                   "new": False, "labels": [], "entries": [], "undated": False})
        if signal not in c["signals"]:
            c["signals"].append(signal)
        c["commits"].update(shas)

    def add_numbers(numbers, signal: str, shas=()) -> None:
        for n in numbers:
            add(f"#{n}", signal, n, shas)

    # 1. Labels on the tracker. An open issue needs a decision too: its fix may already be on main.
    cut = urllib.parse.quote(since)
    open_issues = []
    for label in SECURITY_LABELS:
        for issue in api_list(f"projects/:id/issues?scope=all&state=all&labels={label}&updated_after={cut}&per_page=100"):
            if issue.get("state") == "closed" and (issue.get("closed_at") or "9") >= since[:10]:
                add_numbers([issue["iid"]], f"label {label} on a closed issue")
                c = found[f"#{issue['iid']}"]
                c["labels"].append(("issues", issue))
                c["undated"] = True
                c["new"] |= bool(record) and (not issue.get("closed_at") or when(issue["closed_at"]) >= judged_at)
        for issue in api_list(f"projects/:id/issues?scope=all&state=opened&labels={label}&per_page=100"):
            open_issues.append(issue["iid"])
            add_numbers([issue["iid"]], f"label {label} on an open issue")
            found[f"#{issue['iid']}"]["labels"].append(("issues", issue))
    for mr in api_list("projects/:id/merge_requests?scope=all&state=merged&target_branch=main&labels=security"
                       f"&updated_after={cut}&per_page=100"):
        merge = mr.get("merge_commit_sha") or mr.get("squash_commit_sha") or mr.get("sha")
        if not merge:
            raise Stop(f"merged !{mr.get('iid')} reports no commit")
        if merged_before(merge, base):
            continue
        shas = [s for s in git("rev-list", "--no-merges", f"{merge}^1..{merge}").split() if s in on_main]
        closes = {int(n) for n in re.findall(r"(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? #(\d+)",
                                             mr.get("description") or "")}
        if closes:
            add_numbers(closes, "label security on a merge request", shas)
        else:
            add(f"!{mr['iid']}", "label security on a merge request", None, shas)
        for key in [f"#{n}" for n in closes] or [f"!{mr['iid']}"]:
            found[key]["labels"].append(("merge_requests", mr))
            found[key]["new"] |= merge in unseen

    # 2. Security fragments added on main, and 3. `### Security` entries the line does not have.
    seen_entries = set()
    if record:
        names = git("ls-tree", "-r", "--full-tree", "--name-only", record["main"], "--", "changelog.d/").splitlines()
        old = [git("show", f"{record['main']}:{n}").strip() for n in names if n.endswith(".security.md")]
        seen_entries = {plain(e) for text in old for e in fragment_entries(text)}
        seen_entries |= set(map(plain, security_entries(git("show", f"{record['main']}:CHANGELOG.md"))))
    fragment_text = []
    for sha, c in on_main.items():
        for path in c["fragments"]:
            text = git("show", f"{sha}:{path}").strip()
            fragment_text.append(re.sub(r"^- ", "", text)[:60])
            numbers = refs_in(path) or set(sorted(refs_in(text))[:1])
            if numbers:
                add_numbers(numbers, "security changelog fragment", [sha])
            else:
                add(path, "security changelog fragment", None, [sha])
            for key in [f"#{n}" for n in numbers] or [path]:
                found[key]["entries"] += fragment_entries(text)
        # 4. An advisory named in the commit message.
        for advisory in _ADVISORY.findall(c["body"]):
            numbers = refs_in(c["body"])
            if numbers:
                add_numbers(numbers, "advisory in a commit message", [sha])
            else:
                add(advisory.upper(), "advisory in a commit message", None, [sha])
    have = {e[:60] for e in security_entries(git("show", f"{tips[-1]}:CHANGELOG.md"))}
    for entry in security_entries(git("show", f"{main}:CHANGELOG.md")):
        if entry[:60] in have:
            continue
        numbers = sorted(refs_in(entry))
        if numbers:
            key = f"#{numbers[0]}"
            add_numbers(numbers[:1], "Security entry in CHANGELOG.md")
        elif entry[:60] not in fragment_text:
            key = f"entry: {entry[:60]}"
            add(key, "Security entry in CHANGELOG.md", None, (), entry)
        else:
            continue
        found[key]["entries"].append(entry)
        found[key]["new"] |= bool(record) and plain(entry) not in seen_entries

    # 5. Ordinary bug fixes: not a security signal, so they are listed apart from the rest.
    security = set(found)
    for sha, c in on_main.items():
        for path in c["fixed"]:
            text = re.sub(r"^- ", "", git("show", f"{sha}:{path}").strip())
            numbers = refs_in(path) or set(sorted(refs_in(text))[:1])
            if not numbers:
                add(path, "bug fix changelog fragment", None, [sha], text.split("\n")[0][:100])
            for n in numbers:
                add(f"#{n}", "bug fix changelog fragment", n, [sha])
            for key in [f"#{n}" for n in numbers] or [path]:
                found[key]["entries"] += fragment_entries(text)

    # Every commit on main that names a candidate issue belongs to it.
    for sha, c in on_main.items():
        for n in refs_in(c["body"]):
            if f"#{n}" in found:
                found[f"#{n}"]["commits"].add(sha)

    ids = patch_ids(sorted({s for c in found.values() for s in c["commits"]}))
    line_ids = patch_ids(sorted(on_branch))
    named = {s: refs_in(on_main[s]["body"]) for c in found.values() for s in c["commits"] if s in on_main}
    facts = issue_facts({c["number"] for c in found.values() if c["number"]}.union(*named.values()))
    public = {n for n, issue in facts.items() if not issue["confidential"]}
    tag_files, tagged = set(git("ls-tree", "-r", "--full-tree", "--name-only", prev).splitlines()), commit_time(f"refs/tags/{prev}")
    rows = []
    for key, c in found.items():
        shas = {s: on_main[s] for s in on_main if s in c["commits"]}
        noted, later = in_notes(notes, key, c["number"], c["entries"], shas,
                                bool({"security changelog fragment", "Security entry in CHANGELOG.md"}.intersection(c["signals"])))
        state, why = on_line_state(shas, c["number"], on_branch, ids, line_ids, noted)
        why += later
        if state != ON_LINE:
            held, versions = lock_state(shas, prev, main, tag_files)
            if held:
                state, why = ON_LINE, versions
            elif versions.startswith(f"{prev} has ") and why.startswith(NO_TRACE):
                why = versions + why[len(NO_TRACE):]  # the versions are a trace
            elif versions:
                why += f". {versions[0].upper()}{versions[1:]}"
        dismiss = group(shas)
        if dismiss == NO_SHIPPED_FILE and not (noted and state == ON_LINE) and any(s.startswith("label security") for s in c["signals"]):
            # The commit that fixes it may name no issue, so its test must not stand in for it.
            dismiss, state = None, CANNOT_TELL
            why = ("it has a security label and no commit that names it changes a shipped file, so the fix may name no issue. "
                   f"{why[0].upper()}{why[1:]}")
        is_open = c["number"] in open_issues
        # An open issue is listed whatever this says. With no commit on main there is nothing to patch, so it is not new.
        new = not record or c["new"] or not unseen.isdisjoint(shas) or (state != ON_LINE and bool(shas or not is_open) and (
            (c["undated"] and not shas) or any(labeled_since(kind, item, judged_at) for kind, item in c["labels"])))
        listed = is_open or (new and state != ON_LINE)
        row = {"id": key, "kind": "security" if key in security else "bug fix", "state": state, "why": why,
               "open": is_open, "new": new, "listed": listed, "passed_over": not listed and state != ON_LINE,
               "group": dismiss, "signals": sorted(c["signals"])}
        issue = facts.get(c["number"]) if c["number"] else None
        row["check"] = to_check(notes, noted if why == noted else "", tagged, c["entries"] if key in security else [], issue
                                ) if state == ON_LINE and not listed else []
        if c["number"] and (issue is None or issue["confidential"]):
            # Number only: no title, and no commit subject that would stand in for one.
            row["visibility"] = "confidential" if issue else "visibility unknown, treat as confidential"
            row["title"] = None
            row["commits"] = [{"sha": s} for s in shas]
        else:
            row["visibility"] = "public"
            row["title"] = issue.get("title") if issue else (c["text"] or None)
            # A commit that also names an issue that is not known to be public shows no subject.
            row["commits"] = [{"sha": s, "subject": v["subject"]} if named[s] <= public else {"sha": s}
                              for s, v in shas.items()]
        for commit in row["commits"]:
            commit |= {"likely_fix": likely_fix(on_main[commit["sha"]]), "since_record": commit["sha"] in unseen}
        row["commits"].sort(key=lambda commit: (not commit["likely_fix"], not commit["since_record"]))
        rows.append(row)
    order = {NOT_ON_LINE: 0, CANNOT_TELL: 1, ON_LINE: 2}
    rows.sort(key=lambda r: (order[r["state"]], r["id"]))
    return {
        "line": line, "previous_tag": prev, "main": main, "since": base, "record": record,
        "release_branch": refs.get(branch_ref), "candidates": rows, "base_images": base_images(tips[-1], main),
    }


def have_commit(sha: str) -> None:
    if subprocess.run(["git", "cat-file", "-e", f"{sha}^{{commit}}"], capture_output=True).returncode:
        raise Stop(f"commit {sha[:9]} is not in this clone; run: git fetch {remote()} --tags")


def merged_before(merge: str, base: str) -> bool:
    """Whether a merge commit is already part of the base release. Unknown commits stop the run."""
    have_commit(merge)
    r = subprocess.run(["git", "merge-base", "--is-ancestor", merge, base], capture_output=True)
    if r.returncode not in (0, 1):
        raise Stop(f"git could not compare {merge[:9]} with the release")
    return r.returncode == 0


def record_note(data: dict) -> str:
    """Which record the list goes by, and how many candidates it leaves out."""
    record, line, prev = data["record"], data["line"], data["previous_tag"]
    count = lambda kind: sum(r["passed_over"] and r["kind"] == kind for r in data["candidates"])  # noqa: E731
    if record:
        out = (f"{record['patch']} was judged against main at {record['main'][:9]}. Nothing is new since then for "
               f"{count('security')} security candidate(s) and {count('bug fix')} bug fix(es), which earlier patches passed over.")
        if prev != f"v{record['patch']}":
            out += f" There is no record of {prev} yet, so what only that one passed over counts as new."
    else:
        out = f"There is no record of what an earlier patch of {line} was judged against, so what it passed over counts as new."
    done = sum(r["state"] == ON_LINE and not r["open"] for r in data["candidates"])
    return f"{out} {done} more are on the line already, by its release notes, a cherry-pick trailer, an equal patch or its locked versions."


def check_note(data: dict) -> list[str]:
    """One line with the ids that count as on the line, but not beyond doubt. Numbers only, so none needs hiding."""
    parts = [f"{' '.join(ids)} ({why})" for why in (DIFFERS, CLOSED_LATER)
             if (ids := [r["id"] for r in data["candidates"] if why in r["check"]])]
    return ["Check these against the code on the line. They count as on it, but it may lack a part of what main has: " + "; ".join(parts)] if parts else []


def cmd_candidates(line: str, *flags: str) -> str:
    data = collect(line)
    if "--json" in flags:
        return json.dumps(data, indent=2)
    everything = "--all" in flags
    rows = [r for r in data["candidates"] if everything or r["listed"]]
    unfixed = [r for r in rows if r["open"] and not r["commits"]]
    bugs = [r for r in rows if r["kind"] == "bug fix"]
    fixes = [r for r in rows if r["kind"] == "security" and r not in unfixed]
    out = [f"Line {line}: last stable tag {data['previous_tag']}, main at {data['main']}, "
           f"release/{line} {'at ' + data['release_branch'][:9] if data['release_branch'] else 'does not exist yet'}",
           f"{len(fixes) + len(unfixed)} security candidate(s), {len(bugs)} bug fix(es). Every one needs a decision"
           + (", but not those marked as passed over or on the line." if everything else "."),
           record_note(data) + (" --all lists those too." if not everything and len(rows) < len(data["candidates"]) else ""),
           *check_note(data)]

    def label(r: dict) -> str:
        text = r["title"] or ("" if r["visibility"] == "public" else f"({r['visibility']})")
        return f"- {r['id']} {text}".rstrip() + (" (passed over)" if r["passed_over"] else "")

    def shown(r: dict) -> list[dict]:
        """The commits that look like the fix or brought the row back. All of them when none does."""
        return (not everything and [c for c in r["commits"] if c["likely_fix"] or c["since_record"]]) or r["commits"]

    def short(r: dict) -> str:
        shas = [c["sha"][:9] for c in shown(r)[:4]]
        more = [f"+{len(r['commits']) - len(shas)}"] if len(r["commits"]) > len(shas) else []
        return f"{label(r)}  [{r['state']}] {' '.join(shas + more)}".rstrip()

    for state in (NOT_ON_LINE, CANNOT_TELL, ON_LINE):
        here = [r for r in fixes if r["state"] == state]
        out += ["", f"## {state} ({len(here)})"]
        for r in (r for r in here if not r["group"]):
            out.append(label(r))
            out.append(f"    found by: {'; '.join(r['signals'])}. {r['why']}")
            out += [f"    {c['sha'][:9]} {c.get('subject', '')}".rstrip() for c in shown(r)]
            if len(shown(r)) < len(r["commits"]):
                out.append(f"    and {len(r['commits']) - len(shown(r))} more commit(s) that only mention it")
        out += in_groups(here, short)
    out += ["", f"## open security issues with no commit on main since the release ({len(unfixed)})",
            "Each one needs a decision too: its fix may already be on main, under another number."]
    out += [label(r) for r in unfixed]
    out += ["", f"## bug fixes, choose ({len(bugs)})", "Not security candidates. From the `fixed` changelog fragments on main."]
    out += [short(r) for r in bugs if not r["group"]] + in_groups(bugs, short)
    out += ["", "## base images, line -> main", "The same tag can still be a newer image: a rebuild needs `--pull`."]
    for i in data["base_images"]:
        there, here = (", ".join(i[side]) or "not used" for side in ("main", "line"))
        out.append(f"- {i['file']}: {i['image']} {here}" + (" (same)" if here == there else f" -> {there}"))
    return "\n".join(out)


def in_groups(rows: list[dict], short) -> list[str]:
    """The candidates that one reason may dismiss together, under a heading each."""
    out = []
    for name in (NO_SHIPPED_FILE, SONAR):
        here = [r for r in rows if r["group"] == name]
        if here:
            out += [f"### {name} ({len(here)}): may be left out as a group, with one reason", *map(short, here)]
    return out


# ─── Checks around the push and the tag ──────────────────────────────────────


def numbers_on_main() -> set[int]:
    """The issue numbers that main already names in its log, its files or its file names."""
    ref = f"refs/remotes/{remote()}/main"
    main = git("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}", ok=(0, 1)).strip()
    if not main:
        raise Stop(f"{remote()}/main cannot be read, so it is not known which numbers are public; run: git fetch {remote()}")
    names = git("ls-tree", "-r", "--name-only", main)
    # Colors in stylesheets and drawings look like references. Exit 1 is "no match".
    lines = git("grep", "-hIiE", "-e", "#[1-9]|issue|work_items/", main, "--", ".", ":!*.css", ":!*.svg", ":!*.lock",
                ":!*package-lock.json", ok=(0, 1))
    return refs_in(git("log", "--format=%B", main)) | refs_in(lines) | refs_in(names) | name_numbers(names)


def cmd_public_refs(text: str) -> str:
    """Refuse text that names a confidential issue, or one whose visibility cannot be read.

    A line that starts with `file: ` is a file name, where a bare number counts too. A number
    that main already names is public whatever its issue is, so it is reported and not refused.
    """
    allowed = {int(n) for n in re.findall(r"\d+", os.environ.get("RELEASE_PUBLIC_REFS", ""))}
    names = [row for row in text.splitlines() if row.startswith("file: ")]
    numbers = refs_in(text).union(*map(name_numbers, names)) - allowed
    on_main = numbers_on_main()
    facts = issue_facts(numbers)
    confidential = [n for n in sorted(numbers) if n in facts and facts[n]["confidential"]]
    secret = [n for n in confidential if n not in on_main]
    unknown = [n for n in sorted(numbers - on_main) if n not in facts]
    unread = [n for n in sorted(numbers & on_main) if n not in facts]
    problems = []
    if secret:
        problems.append("confidential: " + ", ".join(f"#{n}" for n in secret))
    if unknown:
        problems.append("not returned by GitLab, so possibly confidential: " + ", ".join(f"#{n}" for n in unknown))
    if problems:
        raise Stop("the public text of this release names issues it must not (" + "; ".join(problems) + "). Rewrite the "
                   "commit that has it: a later commit does not take it out of the history that is pushed. Once you know that a number may be public, name it in "
                   'RELEASE_PUBLIC_REFS="<n> <n>"')
    out = [f"{len(numbers)} issue reference(s) checked"]
    for what, listed in (("Confidential, but main already names them", confidential),
                         ("Not returned by GitLab, but main already names them", unread)):
        if listed:
            out.append(f"{what}: " + ", ".join(f"#{n}" for n in listed))
    if len(out) == 1:
        return out[0] + ", none confidential"
    return ". ".join(out) + ". Read what this patch says about them"


# ─── The line's CI file ──────────────────────────────────────────────────────


def ci_jobs(text: str) -> dict[str, str]:
    """Top-level key -> its block, without comment lines."""
    jobs, name = {}, None
    for row in text.splitlines():
        if not row.strip() or row.lstrip().startswith("#"):
            continue
        if not row[0].isspace():
            name = row.partition(":")[0].strip("\"'")
            jobs[name] = ""
        if name is not None:
            jobs[name] += row + "\n"
    return jobs


def with_parents(name: str, jobs: dict[str, str], seen: tuple = ()) -> list[str]:
    """The job's block, then those of the jobs it extends, nearest first."""
    block = jobs.get(name, "")
    m = re.search(r"^ +extends:(.*(?:\n +- .*)*)", block, re.M)
    parents = re.findall(r"[\w.][\w.-]*", m[1]) if m else []
    return [block] + [b for p in parents if p not in seen for b in with_parents(p, jobs, (*seen, name))]


# What is certainly false, or certainly true, in the push pipeline of a version tag.
_FALSE_ON_TAG = re.compile(
    r"""\$CI_(?:COMMIT_BRANCH|MERGE_REQUEST_\w+|OPEN_MERGE_REQUESTS)(?:\s*(?:==|=~)(?!\s*null\b).*)?"""
    r"""|\$CI_PIPELINE_SOURCE\s*==\s*(["'])(?!push\1)\w+\1|\$CI_COMMIT_TAG\s*==\s*null""")
_TRUE_ON_TAG = re.compile(
    r"""\$CI_COMMIT_TAG(?:\s*!=\s*null|\s*=~\s*/\^v/)?|\$CI_PIPELINE_SOURCE\s*==\s*(["'])push\1""")


def rule_condition(rule: str, column: int) -> str | None:
    """The `if:` of one rule: "" when it has none, None when it cannot be read here.

    `column` is where the rule's keys start. A value that goes on over more lines is not read.
    """
    m = re.search(rf"(?:\A|^ {{{column}}})if:(.*)((?:\n {{{column + 1},}}\S.*)*)", rule, re.M)
    if not m:
        return None if re.search(r"(?<![\w-])if:|<<:|!reference|\A[*&{\[]", rule) else ""
    text = m[1].strip()
    if m[2] or not text or text[0] in ">|*&!":
        return None
    if text[0] in "\"'":
        quoted = re.fullmatch(rf"{text[0]}(.*){text[0]}(?:\s+#.*)?", text)
        return quoted[1] if quoted else None
    return re.sub(r"\s+#.*", "", text)


def can_match_tag(cond: str) -> bool:
    """False only when every `||` branch holds something that is false on a tag."""
    if "(" in cond:
        return True
    return any(not any(_FALSE_ON_TAG.fullmatch(part.strip()) for part in branch.split("&&"))
               for branch in cond.split("||"))


def runs_on_tags(name: str, jobs: dict[str, str]) -> bool:
    """Whether a version tag starts this job by itself. Rules that cannot be read count as yes."""
    for block in with_parents(name, jobs):
        m = re.search(r"^( +)(rules|only|except):(.*)\n((?:\1 .*\n|\1- .*\n)*)", block, re.M)
        if m:
            break
    else:
        return True
    if m[2] == "only":
        return bool(re.search(r"\btags\b", m[3] + m[4]))
    if m[2] == "except":
        return not re.search(r"\btags\b", m[3] + m[4])
    if not m[4]:
        return True  # an anchor or a reference
    dash = re.match(r" *", m[4])[0]
    for rule in re.split(rf"^{dash}- ", m[4], flags=re.M)[1:]:
        when = re.search(r"\bwhen: *[\"']?(\w+)", rule)
        starts = not when or when[1] not in ("never", "manual")
        cond = rule_condition(rule, len(dash) + 2)
        if starts:
            if not cond or can_match_tag(cond):
                return True
        # A rule that stops the job counts only when it certainly applies to every version tag.
        elif cond is not None and (not cond or _TRUE_ON_TAG.fullmatch(cond)) and not re.search(r"\bexists:", rule):
            return False
    return False


def cmd_docs_deploy_check() -> str:
    """A patch tag must not publish an old line's docs over the site.

    `pages` may run on a tag when it reads docs-build's publish decision, which is `skip` for
    any tag but the newest release.
    """
    jobs = ci_jobs(Path(".gitlab-ci.yml").read_text())
    bad = [name for name in jobs if not name.startswith(".") and runs_on_tags(name, jobs) and (
        name == "docs-deploy" or "mike deploy" in "".join(with_parents(name, jobs))
        or (name == "pages" and "publish-decision" not in jobs[name]))]
    if bad:
        raise Stop(f".gitlab-ci.yml deploys docs on a version tag ({', '.join(bad)}), so the tag of this patch would replace "
                   "the published docs site with this line's. Take the tag rule out of the job in the patch")
    return ""


SAFEGUARDS = {"github-release": ("--verify-tag", "--latest=false"), "helm-publish": ("check-chart-registry.sh --candidate",)}


def cmd_tag_jobs() -> str:
    """The jobs a version tag starts, in this working tree against main."""
    main = git("rev-parse", "--verify", "--quiet", f"refs/remotes/{remote()}/main^{{commit}}", ok=(0, 1)).strip()
    if not main:
        raise Stop(f"{remote()}/main cannot be read; run: git fetch {remote()}")
    sides = []
    for text in (Path(".gitlab-ci.yml").read_text(), git("show", f"{main}:.gitlab-ci.yml")):
        jobs = ci_jobs(text)
        sides.append({n: "".join(with_parents(n, jobs)) for n, block in jobs.items()
                      if re.search(r"^ +(?:script|extends|trigger):", block, re.M) and not n.startswith(".") and runs_on_tags(n, jobs)})
    here, there = sides
    differ = sorted(n for n in here.keys() & there.keys() if here[n] != there[n])
    out = [f"{len(here)} job(s) run on a version tag here, {len(there)} on main."]
    for what, names in (("differ from main", differ), ("only here", sorted(here.keys() - there.keys())),
                        ("only on main", sorted(there.keys() - here.keys()))):
        out.append(f"{what} ({len(names)}): {', '.join(names) or 'none'}")
    lacks = [f"{job}: {word}" for job, words in SAFEGUARDS.items() for word in words
             if word in there.get(job, "") and word not in here.get(job, "")]
    out.append("safeguards of main that are missing here: " + ("; ".join(lacks) or "none"))
    return "\n".join(out)


_RUNNING = ("created", "waiting_for_resource", "preparing", "pending", "running", "scheduled", "canceling")


def is_ancestor(old: str, new: str) -> bool:
    have_commit(old)
    have_commit(new)
    r = subprocess.run(["git", "merge-base", "--is-ancestor", old, new], capture_output=True)
    if r.returncode not in (0, 1):
        raise Stop(f"git could not compare {old[:9]} with {new[:9]}")
    return r.returncode == 0


def pipeline_stage(iid: int, head: str) -> tuple[str, str]:
    """The stage of an open merge request whose head is `head`."""
    pipeline = api_object(f"projects/:id/merge_requests/{iid}").get("head_pipeline")
    if pipeline is None or pipeline.get("sha") != head:
        return "pipeline", f"!{iid} has no pipeline for {head[:9]} yet"
    jobs = api_list(f"projects/:id/pipelines/{int(pipeline['id'])}/jobs?per_page=100")
    states = [pipeline.get("status")] + [j.get("status") for j in jobs]
    bad = sorted(j.get("name", "?") for j in jobs if j.get("status") in ("failed", "canceled"))
    if bad or states[0] in ("failed", "canceled"):
        return "pipeline-failed", f"!{iid}, pipeline {pipeline['id']}: {', '.join(bad) or states[0]}"
    if any(s in _RUNNING for s in states):
        return "pipeline", f"!{iid}, pipeline {pipeline['id']} is still running"
    if states[0] != "success" or not jobs:
        raise Stop(f"pipeline {pipeline['id']} of !{iid} is {states[0]!r} with {len(jobs)} job(s), which is not expected")
    return "merge", f"!{iid} is green. The user merges it, without squash and without rebase"


def ported(line: str, tag: str) -> bool:
    """Whether main has the docs version and the changelog section of a patch."""
    main = remote_refs("refs/heads/main").get("refs/heads/main")
    if not main:
        raise Stop(f"no main branch on {remote()}")
    have_commit(main)
    versions = git("show", f"{main}:docs-site/docs-versions.mjs")
    entry = re.findall(rf"\{{ slug: 'v{re.escape(line)}',[^}}\n]*tag: '(v[^']*)'", versions)
    if len(entry) != 1:
        raise Stop(f"docs-versions.mjs on main does not list v{line} exactly once")
    return entry[0] == tag and bool(section(git("show", f"{main}:CHANGELOG.md"), tag[1:]))


_GUARD = "release-main-pipeline-guard"
_RECOVER = "docs/maintainers/known-ci-failures.md, \"Recovering a refused patch release\""


def tag_pipeline(tag: str, commit: str) -> tuple[int, str, list] | None:
    """The newest tag pipeline of `tag` at `commit`: its id, state and guard statuses.

    By commit too: a tag that was deleted and made again leaves its old pipelines behind.
    """
    runs = [p for p in api_list(f"projects/:id/pipelines?scope=tags&ref={urllib.parse.quote(tag, safe='')}&per_page=100")
            if p.get("sha") == commit]
    if not runs:
        return None
    run_id = max(int(p["id"]) for p in runs)
    state = next(p.get("status") for p in runs if int(p["id"]) == run_id)
    jobs = api_list(f"projects/:id/pipelines/{run_id}/jobs?per_page=100")
    return run_id, state, [j.get("status") for j in jobs if j.get("name") == _GUARD]


PIPELINE_LIMIT = datetime.timedelta(minutes=15)


def no_pipeline(tag: str) -> tuple[str, str]:
    """GitLab makes the pipeline a moment after the tag. Whether it is late or never came is told by the tag's age.

    A lightweight tag has no time of its own and its commit is older, so the time of the GitLab
    Release counts too, which --tag creates right after the push.
    """
    what = f"GitLab lists no tag pipeline for {tag}"
    made = [api_object(f"projects/:id/repository/tags/{urllib.parse.quote(tag, safe='')}").get("created_at")]
    made += [r.get("created_at") for r in api_list("projects/:id/releases?per_page=100") if r.get("tag_name") == tag]
    times = [when(t) for t in made if t]
    age = datetime.datetime.now(datetime.timezone.utc) - max(times) if times else None
    # A clock that is a little off is fine. A time further ahead says nothing about the age.
    if age is None or age < -PIPELINE_LIMIT:
        raise Stop(f"{what}, and no usable time for the tag, so it cannot be told whether the pipeline is late or never came, nor "
                   f"whether {tag} was published. Look under Build > Pipelines, and run this again once it is there")
    if age <= PIPELINE_LIMIT:
        return "tag-pipeline", f"{what} yet, and the tag is new. Wait a minute and ask again"
    raise Stop(f"{what}, {int(age.total_seconds() // 60)} minutes after it was made, so it cannot be told whether it was published. "
               "Likely causes: the .gitlab-ci.yml of the tagged commit is not valid, its message has [skip ci], more than "
               "three tags were pushed at once, or GitLab has an incident. See docs/maintainers/known-ci-failures.md, "
               '"A release tag has no pipeline"')


def unfinished(line: str, tag: str) -> tuple[str, str] | None:
    """What the newest tag of the line still lacks, or None when it is finished.

    A later patch must not start before that: a tag that was refused is rebuilt under the same number.
    """
    commit = git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").strip()
    found = tag_pipeline(tag, commit)
    if not found:
        return no_pipeline(tag)
    run_id, state, guard = found
    failed = state in ("failed", "canceled")
    if guard and (guard[0] in ("failed", "canceled") or (failed and guard[0] != "success")):
        if tag.rsplit(".", 1)[1] == "0":
            recover = ("see docs/maintainers/known-ci-failures.md for the refusal. An X.Y.0 can be fixed forward, so the "
                       "patch recovery recipe is not for it")
        else:
            recover = f"follow {_RECOVER}. That reuses the number: do not start the next one"
        return "refused", f"{_GUARD} of {tag} did not pass (pipeline {run_id}), so it is not published. Retry the job, or {recover}"
    if state in _RUNNING:
        return "tag-pipeline", f"the tag pipeline {run_id} of {tag} is still running"
    if not guard or guard[0] != "success" or state not in ("success", "manual", "failed", "canceled"):
        raise Stop(f"tag pipeline {run_id} of {tag} is {state!r} and its {_GUARD} is {guard or 'missing'}, which is not expected")
    if failed:
        return "tag-failed", f"the tag pipeline {run_id} of {tag} failed after the guard passed; retry what failed"
    if not any(r.get("tag_name") == tag for r in api_list("projects/:id/releases?per_page=100")):
        return "release", (f"{tag} has no GitLab Release. Create it: glab release create {tag} --name {tag} "
                           "--notes-file <its CHANGELOG.md section>")
    if tag.rsplit(".", 1)[1] != "0" and not ported(line, tag):
        return "docs", f"{tag} is published and main does not have its docs and changelog yet"
    return None


def branch_requests(branch: str, target: str) -> list[dict]:
    mrs = api_list(f"projects/:id/merge_requests?scope=all&state=all&per_page=100"
                   f"&source_branch={urllib.parse.quote(branch, safe='')}&target_branch={urllib.parse.quote(target, safe='')}")
    if not all(isinstance(m.get("iid"), int) and m.get("state") in ("opened", "closed", "merged", "locked") for m in mrs):
        raise Stop("GitLab returned a merge request without its number or a known state")
    return mrs


def extra_commits(prev: str, tip: str) -> bool:
    """Whether the release branch holds something that the previous tag does not."""
    have_commit(tip)
    return git("rev-parse", f"{tip}^{{tree}}") != git("rev-parse", f"{prev}^{{tree}}")


def merged_without_branch(line: str, prev: str, version: str) -> None:
    """Stop when release/X.Y has moved on from the previous tag and the patch branch is gone.

    GitLab removes the source branch on merge and `wt prune` the local one, so a merged patch
    that is not tagged yet would otherwise read as nothing begun.
    """
    branch, target = f"chore/release-{version}", f"release/{line}"
    tip = remote_refs(f"refs/heads/{target}").get(f"refs/heads/{target}")
    if not tip or not extra_commits(prev, tip):
        return
    for m in branch_requests(branch, target):
        sha = m.get("sha")
        if m["state"] == "merged" and sha and is_ancestor(sha, tip):
            raise Stop(f"!{m['iid']} is merged into {target} and {version} is not tagged, but {branch} is gone. Run: "
                       f"git branch {branch} {sha}\nThen run --status again")
    if os.environ.get("RELEASE_ALLOW_EXTRA_LINE_COMMITS") != "1":
        raise Stop(f"{target} has changes that are not in {prev}, and there is no {branch}")


def main_moved(line: str, branch: str) -> str:
    """A line to add when main has gained commits since /patch judged it, or "" when it has not."""
    again = f"run patch-line.py candidates {line}"
    judged = git("config", "--get", f"branch.{branch}.visibanPatchMain", ok=(0, 1)).strip()
    if not judged:
        return f"\nwhich main /patch judged is not recorded; {again}"
    main = remote_refs("refs/heads/main").get("refs/heads/main")
    if not main:
        raise Stop(f"no main branch on {remote()}")
    have_commit(main)
    have_commit(judged)
    count = int(git("rev-list", "--count", f"{judged}..{main}"))
    return f"\nmain has {count} commits since /patch judged it; {again}" if count else ""


def branch_stage(line: str, prev: str, version: str) -> tuple[str, str]:
    branch, target = f"chore/release-{version}", f"release/{line}"
    head = git("rev-parse", "--verify", "--quiet", f"refs/heads/{branch}^{{commit}}", ok=(0, 1)).strip()
    there = remote_refs(f"refs/heads/{branch}").get(f"refs/heads/{branch}")
    if not head:
        if there:
            raise Stop(f"{branch} is on {remote()} and not in this clone; run: git fetch {remote()} {branch}:{branch}")
        merged_without_branch(line, prev, version)
        data = collect(line)
        # An open issue needs no patch until something on main can fix it. Without a record, nothing says when that came.
        rows = [r for r in data["candidates"] if r["new"] and r["state"] != ON_LINE]
        note = "\n".join(["", record_note(data), *check_note(data), ""]) + f"{sum(r['open'] for r in data['candidates'])} security issue(s) are open."
        if not rows:
            return "done", (f"{prev} is finished and main has no {'new ' if data['record'] else ''}fix that the line lacks. Image and "
                            f"lock file scans are not part of this; /patch runs them{note}")
        return "patch", (f"there is no {branch}; {len(rows)} {'new ' if data['record'] else ''}candidate(s) are not on the line, "
                         f"which /patch lists{note}")
    tip = cmd_release_branch(line, prev)
    if not is_ancestor(prev, head):
        raise Stop(f"{branch} is not built on {prev}")
    version_file = git("show", f"{head}:frontend/package.json")
    prepared = f'"version": "{version}"' in version_file and bool(section(git("show", f"{head}:CHANGELOG.md"), version))
    if not prepared:
        ready = git("config", "--get", f"branch.{branch}.visibanPatchReady", ok=(0, 1)).strip()
        if ready == head and head != git("rev-parse", f"{prev}^{{commit}}").strip():
            return "prepare", f"/patch finished {branch} at {head[:9]}" + main_moved(line, branch)
        return "patch", f"/patch has not finished {branch} as it is now, at {head[:9]}"
    mrs = branch_requests(branch, target)
    merged = [m for m in mrs if m["state"] == "merged" and m.get("sha") == head]
    if merged:
        have_commit(tip)
        if not is_ancestor(head, tip):
            raise Stop(f"!{merged[0]['iid']} is merged, but {head[:9]} is not in {target}; was it squashed or rebased?")
        # A tag that was refused and then deleted leaves its pipeline, so the same commit must not be tagged again.
        refused = tag_pipeline(f"v{version}", head)
        if refused and refused[2][:1] != ["success"]:
            return "refused", (f"{_GUARD} of v{version} did not pass at {head[:9]} (pipeline {refused[0]}), so do not tag that "
                               f"commit again. Follow {_RECOVER}. That reuses the number")
        return "tag", f"!{merged[0]['iid']} is merged. --tag checks its pipeline again"
    if extra_commits(prev, tip):
        if os.environ.get("RELEASE_ALLOW_EXTRA_LINE_COMMITS") != "1":
            raise Stop(f"{target} has changes that are not in {prev}, and no merged request has {head[:9]} as its head")
    opened = [m for m in mrs if m["state"] == "opened"]
    if len(opened) > 1:
        raise Stop(f"more than one open merge request from {branch}")
    if there and there != head and not is_ancestor(there, head):
        raise Stop(f"{branch} on {remote()} has commits that this clone's branch lacks")
    if not opened or there != head or opened[0].get("sha") != head:
        return "push", f"{branch} at {head[:9]} is not all pushed, or has no open merge request" + main_moved(line, branch)
    return pipeline_stage(opened[0]["iid"], head)


def cmd_status(line: str) -> str:
    """Which stage comes next, from git and GET calls only."""
    if git("rev-parse", "--is-shallow-repository").strip() != "false":
        raise Stop(f"this clone is shallow; run: git fetch --unshallow {remote()}")
    prev, patch = line_tag(line)
    version = f"{line}.{patch + 1}"
    pending = unfinished(line, prev)
    if pending:
        version = prev[1:]  # the number in hand; no later one is proposed until it is finished
    stage, why = pending or branch_stage(line, prev, version)
    out = [f"stage: {stage}", f"version: {version}", f"previous: {prev}", why]
    where = re.search(rf"^worktree (.*)\n(?:(?!worktree ).+\n)*?branch refs/heads/chore/release-{re.escape(version)}$",
                      git("worktree", "list", "--porcelain"), re.M)
    out.append(f"worktree: {where[1] if where else 'none'}")
    return "\n".join(out)


def cmd_open_mr(line: str, version: str) -> str:
    mrs = api_list("projects/:id/merge_requests?scope=all&state=opened&per_page=100"
                   f"&source_branch={urllib.parse.quote(f'chore/release-{version}', safe='')}"
                   f"&target_branch={urllib.parse.quote(f'release/{check_line(line)}', safe='')}")
    if len(mrs) > 1:
        raise Stop(f"more than one open merge request from chore/release-{version}")
    return str(mrs[0]["iid"]) if mrs else ""


def cmd_mr_ready(tag: str, head: str) -> str:
    """The merge request to tag, judged by the code that will judge the tag.

    It loads release-main-pipeline-guard from the commit being tagged, because that is the
    copy the tag pipeline runs, and gives it glab to read with. Only one answer is supplied
    here: the tag does not exist yet, so the guard is told that it will be at `head`.
    """
    spec = importlib.util.spec_from_file_location("release_guard", Path("scripts/wait-for-main-pipeline.py").resolve())
    guard = importlib.util.module_from_spec(spec)
    sys.dont_write_bytecode = True  # leave no __pycache__ in the tree that is about to be tagged
    sys.modules["release_guard"] = guard
    spec.loader.exec_module(guard)

    class Glab(guard.GitLab):
        def _get(self, path: str, params: dict) -> object:
            return api(f"projects/:id{path}" + ("?" + urllib.parse.urlencode(params) if params else ""))

        def protected_tag_commit(self, name: str) -> str | None:
            return head if name == tag else super().protected_tag_commit(name)

    gl = Glab("https://gitlab.com/api/v4", str(api_object("projects/:id")["id"]), None)
    try:
        pipeline, problems = guard.release_mr_pipeline(gl, head, tag, "main")
        if pipeline is None:
            raise Stop(f"{tag} cannot be tagged yet: " + "; ".join(problems))
        verdict, bad, waiting, _ = guard.evaluate(gl.jobs(pipeline["id"]), guard.MR_REQUIRED,
                                                  "missing, but a patch release needs it")
    except guard.ApiError as exc:
        raise Stop(str(exc)) from None
    if verdict != "PASS":
        raise Stop(f"merge-request pipeline {pipeline['id']} is not green: " + "; ".join(bad + waiting))
    return str(pipeline["ref"]).split("/")[2]


# ─── The rebuilt lock files ──────────────────────────────────────────────────


def lock_pins(text: str) -> dict[str, str]:
    return {name.lower().replace("_", "-"): version
            for name, version in re.findall(r"^([\w.-]+)(?:\[[^\]]*\])?==([^\s;\\]+)", text, re.M)}


def is_major(old: str, new: str) -> bool:
    """A change of the first number, unless that is a year."""
    first = [int((re.findall(r"\d+", v) or ["0"])[0]) for v in (old, new)]
    return first[0] != first[1] and first[0] < 1990


def lock_report(old_lock: str, new_lock: str, requirements: str) -> str:
    old, new = lock_pins(old_lock), lock_pins(new_lock)
    if not old or not new:
        raise Stop("a backend/requirements.lock has no pins in it")
    direct = {m.lower().replace("_", "-") for m in re.findall(r"^([A-Za-z0-9][\w.-]*)", requirements, re.M)}
    major, zero, compatible, added, removed = compare_pins(old, new)
    row = lambda n: f"  {n} {old[n]} -> {new[n]}"  # noqa: E731
    return grouped(("MAJOR, transitive: hold back unless an advisory needs it", [row(n) for n in major if n not in direct]),
                   ("MAJOR, in requirements.txt: ask the user", [row(n) for n in major if n in direct]),
                   ("minor of a 0.x version: goes in, but read its release notes", [row(n) for n in zero]),
                   ("compatible", [row(n) for n in compatible]),
                   ("added", [f"  {n} {new[n]}" for n in added]),
                   ("removed", [f"  {n} {old[n]}" for n in removed]))


def compare_pins(old: dict[str, str], new: dict[str, str]) -> tuple[list[str], ...]:
    """The names that are major, minor-of-0.x and compatible changes, added and removed."""
    changed = [n for n in sorted(old.keys() & new.keys()) if old[n] != new[n]]
    major = [n for n in changed if is_major(old[n], new[n])]
    zero = [n for n in changed if n not in major and old[n].startswith("0.") and old[n].split(".")[1] != new[n].split(".")[1]]
    return (major, zero, [n for n in changed if n not in major + zero],
            sorted(new.keys() - old.keys()), sorted(old.keys() - new.keys()))


def grouped(*groups: tuple[str, list[str]]) -> str:
    return "\n".join(part for name, rows in groups for part in (f"{name} ({len(rows)})", *rows))


def npm_packages(lock: str) -> dict[str, dict]:
    try:
        packages = json.loads(lock)["packages"]
        return {path: entry for path, entry in packages.items() if path and "version" in entry}
    except (ValueError, KeyError, TypeError, AttributeError):
        raise Stop("a frontend/package-lock.json cannot be read") from None


def npm_lock_report(old_lock: str, new_lock: str) -> str:
    """By install path, because nested copies of a package move on their own. What ships is apart from
    what only development installs, which a patch has no reason to move."""
    old, new = npm_packages(old_lock), npm_packages(new_lock)
    if not old or not new:
        raise Stop("a frontend/package-lock.json has no packages in it")
    out = []
    for kind, dev in (("shipped", False), ("development-only", True)):
        was, now = ({path.removeprefix("node_modules/"): e["version"] for path, e in packages.items()
                     if bool(e.get("dev") or e.get("devOptional")) is dev} for packages in (old, new))
        major, zero, compatible, added, removed = compare_pins(was, now)
        row = lambda n: f"  {n} {was[n]} -> {now[n]}"  # noqa: E731
        out.append(f"frontend, {kind}\n" + grouped(
            ("MAJOR", [row(n) for n in major]), ("minor of a 0.x version", [row(n) for n in zero]),
            ("compatible", [row(n) for n in compatible]), ("added", [f"  {n} {now[n]}" for n in added]),
            ("removed", [f"  {n} {was[n]}" for n in removed])))
    return "\n".join(out)


def check_playwright(lock: str, ci: str) -> None:
    """The browsers in the CI image only work with their own version of @playwright/test."""
    locked = npm_packages(lock).get("node_modules/@playwright/test", {}).get("version")
    if not locked:
        raise Stop("frontend/package-lock.json has no @playwright/test version")
    tags = re.findall(r"^[^#\n]*mcr\.microsoft\.com/playwright:([^\s\"']*)", ci, re.M)
    found = [re.fullmatch(r"v(\d+\.\d+\.\d+)(?:-\w+)?", tag) for tag in tags]
    if not found or not all(found):
        raise Stop("cannot read the version of the Playwright image in .gitlab-ci.yml")
    images = sorted({m[1] for m in found})
    if images != [locked]:
        raise Stop(f"@playwright/test is {locked} in frontend/package-lock.json and the Playwright image "
                   f"in .gitlab-ci.yml is {' and '.join(images)}; they must be the same")


def cmd_lock_changes(tag: str) -> str:
    lock, npm = "backend/requirements.lock", "frontend/package-lock.json"
    new_npm = Path(npm).read_text()
    check_playwright(new_npm, Path(".gitlab-ci.yml").read_text())
    backend = lock_report(git("show", f"{tag}:{lock}"), Path(lock).read_text(), Path("backend/requirements.txt").read_text())
    return backend + "\n" + npm_lock_report(git("show", f"{tag}:{npm}"), new_npm)


# ─── The step on main after the tag ──────────────────────────────────────────


def section(changelog: str, version: str) -> str:
    m = re.search(rf"^## \[{re.escape(version)}\].*?(?=^## \[|\Z)", changelog, re.M | re.S)
    return m[0] if m else ""


def cmd_judged(line: str, tag: str, given: str) -> str:
    """The commit on main that a patch was judged against, as given or as /patch recorded it. Never a guess."""
    m = _STABLE.fullmatch(tag)
    if not m or f"{m[1]}.{m[2]}" != check_line(line) or int(m[3]) < 1:
        raise Stop(f"{tag} is not a patch of {line}")
    judged = given or git("config", "--get", f"branch.chore/release-{tag[1:]}.visibanPatchMain", ok=(0, 1)).strip()
    if not judged:
        raise Stop(f"it is not known which commit of main {tag} was judged against: this clone has no visibanPatchMain for "
                   f"chore/release-{tag[1:]}. Give the one that `patch-line.py candidates` named: --docs --judged <SHA>")
    sha = git("rev-parse", "--verify", "--quiet", f"{judged}^{{commit}}", ok=(0, 1)).strip() if re.fullmatch(r"[0-9a-f]{7,40}", judged) else ""
    if not sha.startswith(judged):
        raise Stop(f"{judged!r}, given as the commit of main that {tag} was judged against, is not a commit in this clone")
    main = remote_refs("refs/heads/main").get("refs/heads/main")
    if not main:
        raise Stop(f"no main branch on {remote()}")
    check_judged(sha, tag, main)
    return sha


def cmd_port(line: str, tag: str, judged: str, root: Path = Path(".")) -> str:
    """Bring a patch to main: the docs version, the dated changelog section, and what it was judged against."""
    sha = cmd_judged(line, tag, judged)
    m = _STABLE.fullmatch(tag)
    record = root / RECORDS
    records = parse_records(record.read_text()) if record.exists() else {}
    records[line] = {"patch": tag[1:], "main": sha}
    versions, changelog = root / "docs-site/docs-versions.mjs", root / "CHANGELOG.md"
    old = versions.read_text()
    new, n = re.subn(rf"(\{{ slug: 'v{re.escape(line)}',[^}}\n]*tag: ')v[^']*(')", rf"\g<1>{tag}\g<2>", old)
    if n != 1:
        raise Stop(f"docs-versions.mjs does not list v{line} exactly once")
    text, version = changelog.read_text(), tag[1:]
    if not section(text, version):
        ported = section(git("show", f"{tag}:CHANGELOG.md"), version)
        before = f"## [{line}.{int(m[3]) - 1}]"
        at = re.search(rf"^{re.escape(before)}", text, re.M)
        if not ported or not at:
            raise Stop(f"cannot place the {version} section: {'no ' + before + ' heading on main' if ported else 'the tag has none'}")
        changelog.write_text(text[:at.start()] + ported.rstrip() + "\n\n" + text[at.start():])
    versions.write_text(new)
    record.write_text(json.dumps(dict(sorted(records.items(), key=lambda r: [int(n) for n in r[0].split(".")])), indent=2) + "\n")
    out = (f"docs-versions.mjs: v{line} is {tag}. CHANGELOG.md has the {version} section. {RECORDS}: {version} was judged "
           f"against {sha}.")
    broken = broken_links(section(changelog.read_text(), version), root)
    if broken:
        out += "\nLinks in that section that do not resolve here. Retarget them before `npm run check`:"
        out += "".join(f"\n  {link}" for link in broken)
    return out


def anchors(markdown: str) -> set[str]:
    """The heading ids of a page, as mkdocs and as Starlight make them."""
    out, seen, fence = set(), {}, ""
    for row in markdown.splitlines():
        mark = re.match(r"\s*(`{3,}|~{3,})", row)
        if mark:
            if not fence:
                fence = mark[1]
            elif mark[1].startswith(fence):
                fence = ""
        if fence:
            continue
        out |= set(re.findall(r"<a\s[^>]*?(?:id|name)=[\"']([^\"']+)", row))
        m = re.match(r"\s*#{1,6}\s+(.+?)\s*#*\s*$", row)
        if not m:
            continue
        text = m[1]
        own = re.search(r"\s*\{\s*#([\w-]+)[^}]*\}$", text)
        if own:
            out.add(own[1])
            text = text[:own.start()]
        text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
        text = re.sub(r"<[^>`]+>(?=(?:[^`]*`[^`]*`)*[^`]*$)|[`*]", "", text).lower()
        github = re.sub(r"[^\w\- ]", "", text).replace(" ", "-")
        plain = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
        mkdocs = re.sub(r"[-\s]+", "-", re.sub(r"[^\w\s-]", "", plain).strip())
        for slug, joiner in ((github, "-"), (mkdocs, "_")):
            n = seen.get((joiner, slug), 0)
            seen[joiner, slug] = n + 1
            out.add(f"{slug}{joiner}{n}" if n else slug)
    return out


def broken_links(text: str, root: Path) -> list[str]:
    """The links into docs/ whose page or anchor is not in this tree."""
    pages = {}

    def of(path: Path) -> set[str]:
        if path not in pages:
            pages[path] = anchors(path.read_text(errors="replace"))
        return pages[path]

    out = []
    for link in dict.fromkeys(re.findall(r"\]\((?:\./)?(docs/[^)\s]+)", text)):
        name, _, anchor = link.partition("#")
        page = root / name
        if page.exists() and (not anchor or page.suffix != ".md" or anchor in of(page)):
            continue
        elsewhere = [p.relative_to(root).as_posix() for p in sorted((root / "docs").rglob("*.md")) if anchor and anchor in of(p)]
        what = "no such anchor" if page.exists() else "no such page"
        out.append(f"{link}: {what}" + (f"; the anchor is in {', '.join(elsewhere[:3])}" if elsewhere else ""))
    return out


# ─── Self-test ───────────────────────────────────────────────────────────────


def _self_test() -> int:
    """Pure rules here; the commands run against git and a stub glab in scripts/tests/release-line.test.sh."""
    failures = 0

    def check(what: str, good: bool) -> None:
        nonlocal failures
        print(f"SELF-TEST {'OK' if good else 'FAILED'}: {what}")
        failures += not good

    tags = ["v9.8.0", "v9.8.2", "v9.8.10", "v9.8.11-rc.1", "v9.80.99", "v9.9.0", "v9.8.12.1", "v9.8.3^{}"]
    check("the newest stable tag compares as numbers and ignores pre-releases", newest_stable("9.8", tags) == ("v9.8.10", 10))
    check("a line with only pre-releases has no stable tag", newest_stable("9.7", ["v9.7.0-rc.1"]) is None)
    check("issue references are found in every form",
          refs_in("(#12) see issue#13, visiban/visiban#14, issue 15, https://gitlab.com/visiban/visiban/-/issues/16 "
                  "changelog.d/17.security.md changelog.d/tooling-18-x.fixed.md #19/#20 "
                  "Visiban/Visiban#21 gitlab.com/visiban/visiban/issues/22 test_issue_23.py issue: 24") == set(range(12, 25)))
    check("other projects' numbers, entities and hex colors are not references",
          refs_in("acme/tool#21 &#39; #123abc docs/page.md#30") == set())
    check("a number in a file name counts, a migration number does not",
          _REF_NAME.findall("file: tests/test_import_1234.py a/fix-567.spec.ts 0042_card.py v1.3") == ["1234", "567"])
    check("an advisory id holds no issue number", refs_in(
        "changelog.d/GHSA-6746-7777-8888.security.md changelog.d/31-cve-2026-12345.security.md GHSA-1111-2222-3333 (#32)") == {31, 32}
        and name_numbers("file: tests/test_cve_2026_12345.py a/ghsa-6746-abcd-1234.md b/PYSEC-2026-123.md fix-567.ts") == {567})
    a, b = "a" * 40, "b" * 40
    fix = {a: {"subject": "fix: x", "body": "fix: x (#5)"}}
    state = lambda line, ids=None, lids=(), found=fix: on_line_state(  # noqa: E731
        found, 5, line, ids or {}, {f"{n}" * 40: pid for n, pid in enumerate(lids, 1)})[0]
    check("a cherry-pick trailer proves it", state({b: {"subject": "s", "body": f"(cherry picked from commit {a})"}}) == ON_LINE)
    lists = ("cherry picked from commits {} and {}", "cherry-picked from commits {}, {}", "cherry picked from commits: {}, and {}",
             "cherry picked from commit {}\ncherry picked from commit {}")
    check("a trailer may name several commits", all(picked_from(t.format(a, b[:9])) == {a: True, b[:9]: True} for t in lists)
          and picked_from(f"cherry picked from commit {a} which fixes {b}") == {a: False})
    check("a trailer for a part of a commit is `cannot tell`", all(
        state({b: {"subject": "s", "body": f"(cherry picked from commits {a}{more})"}}) == CANNOT_TELL
        for more in (" and 1234567, accounts files only", ",\nwithout the tests")))
    check("a partial pick said before `cherry picked` is `cannot tell`", state(
        {b: {"subject": "s", "body": f"(partially cherry picked from commit {a})"}}) == CANNOT_TELL)
    pick, c, d = {"subject": "fix: x", "body": f"(cherry picked from commit {a})"}, "c" * 40, "d" * 40
    check("a pick that the line reverted is `cannot tell`", all(state({b: pick, c: undo}) == CANNOT_TELL for undo in (
        {"subject": "s", "body": f"This reverts commit {b}."}, {"subject": "s", "body": f"This reverts commit {a[:12]}."},
        {"subject": 'Revert "fix: x"', "body": "by hand"}))
          and state({"1" * 40: {"subject": "s", "body": ""}, d: {"subject": "s", "body": "This reverts commit " + "1" * 40}},
                    {a: "p"}, ["p"]) == CANNOT_TELL
          and state({b: pick, c: {"subject": "s", "body": f"This reverts commit {d}."}}) == ON_LINE)
    check("an equal patch-id proves it", state({}, {a: "p"}, ["p"]) == ON_LINE)
    check("the same issue on the line without proof is `cannot tell`", state({b: {"subject": "s", "body": "port (#5)"}}) == CANNOT_TELL)
    check("no commit on main is `cannot tell`", state({}, found={}) == CANNOT_TELL)
    two = {**fix, b: {"subject": "fix: y", "body": "fix: y (#5)"}}
    check("half of the commits on the line is `cannot tell`", state({}, {a: "p"}, ["p"], two) == CANNOT_TELL)
    check("no trace on the line is `not on the line`", state({}) == NOT_ON_LINE)
    touched = lambda subject, *files: group({a: {"subject": subject, "files": list(files)}})  # noqa: E731
    check("CI, test and docs changes and Sonar fixes are groups; a shipped or unknown file is not", [
        touched("ci: x", ".gitlab-ci.yml", "scripts/check-x.sh", "backend/boards/tests/test_a.py", "docs/a.md", "frontend/src/A.test.tsx"),
        touched("chore(sonar): x", "backend/boards/views.py"), touched("docs: x", "docs/a.md", "scripts/backup.sh"),
        touched("ci: x", "some-new-file"), group({})] == [NO_SHIPPED_FILE, SONAR, None, None, None])
    check("images are read from a Dockerfile, without stages or build arguments", image_refs("web/Dockerfile.prod",
          "ARG R=docker.io\nFROM ${R}/node:1-alpine AS builder\nFROM --platform=x builder AS dev\nFROM nginx\nCOPY --from=busybox:2 a b\n"
          "COPY --from=builder a b\n") == {"node:1-alpine", "nginx", "busybox:2"})
    check("and from compose and chart values", image_refs("values.yaml",
          'image: "db:1"\nx:\n  image:\n    repository: ghcr.io/visiban/visiban/backend\n    tag: "v1"\n  y:\n    repository: a/b\n'
          '    # why\n    tag: "2"\n') == {"db:1", "a/b:2"})
    check("blank and comment lines between a repository and its tag do not part them", image_refs("values.yaml",
          '  repository: a\n\n   \n# at the margin\n      # deeper\n  tag: "1"\n  repository: b\n  tag:\n') == {"a:1", "b:"})
    check("another indent or a key in between parts them, without backtracking", not any(image_refs("values.yaml", t) for t in (
        "  repository: a\n    tag: 1\n", "  repository: a\n  pullPolicy: x\n  tag: 1\n",
        '  repository: ""\n  tag: 1\n', "  repository: a\n" + "  \n" * 2000 + "  zzz\n")))
    check("an image tag is not a registry port", [split_image(i) for i in ("r:5000/a/b:1", "r:5000/a", "n:1@sha256:0")]
          == [("r:5000/a/b", "1"), ("r:5000/a", "(no tag)"), ("n", "1@sha256:0")])
    tag, main_only = "    - if: '$CI_COMMIT_TAG =~ /^v/'\n", "    - if: '$CI_COMMIT_BRANCH == \"main\"'\n"
    on_tags = lambda body, more="": runs_on_tags("j", ci_jobs(f"j:\n  script: [x]\n{body}{more}"))  # noqa: E731
    check("a job that a tag starts is found", all(map(on_tags, (
        "  rules:\n" + tag, "  rules:\n" + main_only + tag + "      variables:\n        A: b\n", "", "  rules: *shared\n",
        "  only:\n    - tags\n", "  rules:\n  - changes: [a]\n", "  rules:\n    # note\n" + tag,
        "  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"push\"'\n")))
          and on_tags("  extends: .p\n", ".p:\n  rules:\n" + tag))
    never = lambda cond: f"  rules:\n    - if: '{cond}'\n      when: never\n{tag}"  # noqa: E731
    check("a condition that cannot be read counts as yes", all(map(on_tags, (
        never("$CI_COMMIT_TAG =~ /-rc/"), never("$CI_COMMIT_TAG && $SKIP"),
        "  rules:\n    - if: >-\n        $CI_COMMIT_TAG\n",
        "  rules:\n    - if: >-\n        $SKIP\n      when: never\n" + tag,
        "  rules:\n    - if: $CI_COMMIT_BRANCH == \"main\" ||\n        $CI_COMMIT_TAG\n",
        "  rules:\n    - if: '$CI_COMMIT_REF_NAME =~ /^v/'\n",
        "  rules:\n    - if: '$CI_COMMIT_BRANCH == null'\n",
        "  rules:\n    - if: '$CI_COMMIT_BRANCH == \"main\" || $CI_COMMIT_REF_NAME =~ /^v/'  # why\n"))))
    check("a job that it does not start is not", not any(map(on_tags, (
        "  rules:\n" + main_only, "  rules:\n" + tag + "      when: never\n    - when: on_success\n", "  rules:\n" + tag + "      when: manual\n",
        "  only: [main]\n", "  except: [tags]\n", never("$CI_COMMIT_TAG =~ /^v/"), never("$CI_PIPELINE_SOURCE == \"push\""),
        "  rules:\n    - if: '$CI_PIPELINE_SOURCE == \"schedule\" && $X == \"true\"'\n",
        "  rules:\n    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'\n      changes:\n        - a\n"))) and not on_tags("  extends:\n    - .p\n", ".p:\n  rules:\n" + main_only))
    lock = lock_report("a==1.9 \\\n    --hash=x\nB_c==0.4.1\nd==2.0\ne==1.0\ngone==1\ncal==2026.3\n",
                       "a==2.0 ; python_version > '3'\nb-c==0.5.0\nd==3.1\ne==1.4\nextra[x]==1\ncal==2027.1\n", "d>=2\n# a\ne~=1.0\n")
    check("major jumps of transitive packages are told apart", lock == (
        "MAJOR, transitive: hold back unless an advisory needs it (1)\n  a 1.9 -> 2.0\n"
        "MAJOR, in requirements.txt: ask the user (1)\n  d 2.0 -> 3.1\n"
        "minor of a 0.x version: goes in, but read its release notes (1)\n  b-c 0.4.1 -> 0.5.0\n"
        "compatible (2)\n  cal 2026.3 -> 2027.1\n  e 1.0 -> 1.4\n"
        "added (1)\n  extra 1\nremoved (1)\n  gone 1"))
    npm = lambda **pins: json.dumps({"packages": {"": {"version": "1"}, **{  # noqa: E731
        f"node_modules/{n.replace('__', '/node_modules/')}": {"version": v.lstrip("+?"), **({"dev": True} if v.startswith("+") else {"devOptional": True} if v.startswith("?") else {})}
        for n, v in pins.items()}}})
    report = npm_lock_report(npm(a="1.0.0", b__a="1.0.0", z="0.1.0", gone="1.0.0", t="+1.0.0", moved="+1.0.0", opt="?1.0.0"),
                             npm(a="2.0.0", b__a="1.1.0", z="0.2.0", new="1.0.0", t="+2.0.0", moved="1.0.0", opt="?1.1.0"))
    check("frontend changes are listed by path, shipped and development-only apart", report == (
        "frontend, shipped\nMAJOR (1)\n  a 1.0.0 -> 2.0.0\nminor of a 0.x version (1)\n  z 0.1.0 -> 0.2.0\n"
        "compatible (1)\n  b/node_modules/a 1.0.0 -> 1.1.0\nadded (2)\n  moved 1.0.0\n  new 1.0.0\nremoved (1)\n  gone 1.0.0\n"
        "frontend, development-only\nMAJOR (1)\n  t 1.0.0 -> 2.0.0\nminor of a 0.x version (0)\ncompatible (1)\n  opt 1.0.0 -> 1.1.0\n"
        "added (0)\nremoved (1)\n  moved 1.0.0"))

    def refused(lock: str, ci: str) -> str:
        try:
            check_playwright(lock, ci)
        except Stop as exc:
            return str(exc)
        return ""

    pw = json.dumps({"packages": {"node_modules/@playwright/test": {"version": "1.2.3", "dev": True}}})
    image = "  image: mcr.microsoft.com/playwright:v{}-noble\n".format
    check("Playwright in the lock and the CI image agree",
          not refused(pw, image("1.2.3") + "# mcr.microsoft.com/playwright:v9.9.9\n" + image("1.2.3")))
    check("a different image, or two images that disagree, is refused",
          all("must be the same" in refused(pw, ci) for ci in (image("1.2.4"), image("1.2.3") + image("1.2.4"))))
    check("an image version that cannot be read is refused", all("cannot read" in refused(pw, ci) for ci in (
        "", "  image: mcr.microsoft.com/playwright:latest\n", image("1.2.3") + "  image: mcr.microsoft.com/playwright:$PW\n")))
    check("a lock without a readable Playwright version is refused", all(
        refused(lock, image("1.2.3")) for lock in ("{", "[]", '{"packages": {}}')))
    check("Security entries are read with their continuation lines, and only those",
          security_entries("### Security\n- one\n  more\n- two\n### Fixed\n- three\n") == ["one more", "two"])
    check("heading ids are made both ways, outside code fences", anchors(
        "## Kubernetes / Helm\n## `A_B` notes {#own}\n```\n## no\n```\n## Twice\n## Twice\n") >=
        {"kubernetes--helm", "kubernetes-helm", "own", "a_b-notes", "twice", "twice-1", "twice_1"}
        and "no" not in anchors("```\n## no\n```\n"))
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "docs").mkdir()
        (Path(tmp) / "docs/a.md").write_text("# A\n")
        (Path(tmp) / "docs/b.md").write_text("## Log format\n")
        check("a link to a missing page or anchor is named, with where the anchor went", broken_links(
            "[x](docs/a.md#log-format) [y](docs/b.md#log-format) [z](docs/c.md) [w](https://x.invalid/docs/a.md#n)", Path(tmp))
            == ["docs/a.md#log-format: no such anchor; the anchor is in docs/b.md", "docs/c.md: no such page"])
    check("released entries are compared without their numbers, dash or line breaks", [plain(e) for e in fragment_entries(
        "Closes a\n  hole (#5, #6).\n- Two (see #7)\n")] == ["Closes a hole", "Two (see #7)"])
    noted = lambda line, found=fix: on_line_state(found, 5, line, {}, {}, "in the notes")  # noqa: E731
    hand, d = {"subject": "fix: z", "body": "fix: z (#5)"}, "d" * 40
    check("released notes prove it, with a hand-made backport, no trace or no commit on main",
          [noted({b: hand}), noted({}), noted({}, {})] == [(ON_LINE, "in the notes")] * 3)
    check("but not against a restricted trailer or a revert on the line", [noted(line)[0] for line in (
        {b: {"subject": "s", "body": f"(cherry picked from commit {a}, one part)"}},
        {b: hand, d: {"subject": "s", "body": f"This reverts commit {b}."}},
        {b: pick, d: {"subject": 'Revert "fix: x"', "body": ""}})] == [CANNOT_TELL] * 3)
    check("an entry is about the numbers that end it or follow its bold title", [about(e) for e in (
        "Drags (#5, #6)", "Drags (#7 #8) (#9).", "**Upgraded x** (#5). What you may notice: - a", "**Drags** again (#5) and (#6)")]
        == [{5, 6}, {7, 8, 9}, {5}, {6}])
    check("not about those that it mentions", not any(map(about, (
        "Drags. The rest (#5) comes later", "The rest is in #5", "Drags (see #5)", "**Drags** and **drops** (#5) are open"))))
    unfixed = ("The image still has CVE-2026-1111, which has no fix yet", "CVE-2026-1111 does not affect this image",
               "Visiban isn\u2019t affected by CVE-2026-1111", "CVE-2026-1111 is not yet fixed", "Unaffected: CVE-2026-1111")
    check("an advisory that the notes call unfixed or harmless is not one that they fix", not any(advisories([e]) for e in unfixed)
          and not any(about(e + " (#5)") for e in unfixed) and not advisories(["Fixes CVE-2026-1111 in one image", unfixed[0]]))
    check("another sentence does not take a fix away", advisories(
        ["Fixes CVE-2026-2222; the image still has CVE-2026-1111.", "Fixes ghsa-aaaa-bbbb-cccc. Compose installs are not affected"])
        == {"CVE-2026-2222", "GHSA-AAAA-BBBB-CCCC"} and about("A file over the limit is refused; a small one is not affected (#5)") == {5})
    old = {"version": "9.8.1", "numbers": {5, 7}, "security": {7}, "names": {"changelog.d/x.fixed.md"}, "texts": {"One", "Two"}, "later": {b}}
    hit = lambda *args, security=False: in_notes([old], *args, security)[0] != ""  # noqa: E731
    check("a candidate is in the notes by number, fragment name or all of its text", [
        hit("#5", 5, [], [a]), hit("changelog.d/x.fixed.md", None, [], []), hit("#6", 6, ["One (#6)", "Two."], [a]),
        hit("#6", 6, ["One", "Three"], [a]), hit("#6", 6, [], [a]), hit("#5", 5, [], [a, b])] == [True] * 3 + [False] * 3)
    check("a security fix needs notes that have it as one, or its text", [hit(*args, [a], security=True) for args in (
        ("#7", 7, []), ("#5", 5, ["One"]), ("#5", 5, []), ("#5", 5, ["Three"]))] == [True, True, False, False])
    lock = "# made by a tool\na==1.2 \\\n    --hash=x\nb==2.0 ; x\nb==1.0 ; y\n"
    check("a requirements lock is read, with two pins of one package as one", lock_versions("r.lock", lock) == {"a": "1.2", "b": "2.0 and 1.0"})
    npm_lock = json.dumps({"packages": {"": {"version": "9"}, "node_modules/a": {"version": "1.0.0", "resolved": "https://registry.npmjs.org/a"},
                                        "node_modules/a/node_modules/b": {"version": "2.0.0", "resolved": "git+ssh://x"}}})
    check("an npm lock is read by path, and a package from elsewhere has its source", lock_versions("x/package-lock.json", npm_lock) == {
        "node_modules/a": "1.0.0", "node_modules/a/node_modules/b": "2.0.0 from git+ssh://x"})

    def unreadable(name: str, text: str) -> bool:
        try:
            lock_versions(name, text)
        except Stop:
            return True
        return False

    check("a lock that cannot be read in full is refused", all(unreadable(*bad) for bad in (
        ("r.lock", ""), ("r.lock", "a==1\nb @ git+https://x\n"), ("package-lock.json", ""), ("package-lock.json", '{"packages": {}}'))))
    check("equal versions and newer ones of a release series are enough", all(same_or_newer(*v) for v in (
        ("1.2", "1.2"), ("1.2.10", "1.2.9"), ("1.2.0", "1.2"), ("1.2", "1.2.0"), ("1.2rc1", "1.2rc1"))))
    check("a newer minor or major version is enough only when main has it now",
          not any(same_or_newer(*v) for v in (("7.8.0", "7.7.1"), ("7.8.0", "7.7.1", "7.9.0"), ("0.9.0", "0.8.2"), ("8.0", "7.7")))
          and all(same_or_newer(v, w, v) for v, w in (("7.8.0", "7.7.1"), ("8.0", "7.7")))
          and not same_or_newer("7.6.0", "7.7.1", "7.6.0"))
    check("older ones, another major version and what is no plain number are not", not any(same_or_newer(*v) for v in (
        ("1.2.9", "1.2.10"), ("1.2", "1.2.1"), ("3.0", "2.4"), ("1.2rc2", "1.2"), ("1.2.1", "1.2.post1"), ("2.0 and 1.0", "1.0"))))
    n, deep = "node_modules/p", "node_modules/q/node_modules/p"
    check("a line with every changed version has the change", not any(behind({n: "1.0", "node_modules/z": "5"}, {n: "1.1", "node_modules/z": "5"}, on, {})
                                                                     for on in ({n: "1.1"}, {n: "1.1.3", "node_modules/z": "4"}, {n: "1.1", deep: "1.1"})))
    check("a newer minor version of a package is behind, unless main has it",
          behind({n: "1.0"}, {n: "1.1"}, {n: "1.2"}, {n: "1.3"}) != "" and behind({n: "1.0"}, {n: "1.1"}, {n: "1.2"}, {n: "1.2"}) == "")
    check("a line with an older copy, a copy that main removed, or none is behind", all((
        behind({n: "1.0"}, {n: "1.1"}, {n: "1.0"}, {}), behind({n: "1.0"}, {n: "1.1"}, {n: "1.1", deep: "1.0"}, {}),
        behind({n: "1.0"}, {}, {n: "1.0"}, {}), behind({n: "1.0"}, {n: "1.1"}, {"node_modules/z": "1"}, {}), behind({n: "1.0"}, {n: "1.0"}, {n: "1.0"}, {}))))
    at = datetime.datetime(2000, 1, 2, tzinfo=datetime.timezone.utc)
    part = [{**old, "whole": {"One hole", "Two"}, "at": at}]
    doubt = lambda texts=(), by=noted_in(old), **issue: to_check(part, by, at, list(texts), issue)  # noqa: E731
    check("a security text that the notes do not have in full is to be checked", [doubt(["One hole (#5)."]), doubt(["One hole, and a log (#5)"]),
          doubt(["Another"], by="")] == [[], [DIFFERS], []])
    check("so is an issue closed after the release, or closed with no date", [doubt(state="closed", closed_at=t) for t in (
        "2000-01-01T00:00:00Z", "2000-01-03T00:00:00Z", None)] == [[], [CLOSED_LATER], [CLOSED_LATER]] and not doubt(state="opened"))

    def refused(text: str) -> bool:
        try:
            parse_records(text)
        except Stop:
            return True
        return False

    entry = lambda line="9.8", patch="9.8.2", main=a, more="": f'"{line}": {{"patch": "{patch}", "main": "{main}"{more}}}'  # noqa: E731
    check("a record is a line, its patch and a full SHA", parse_records("{" + entry() + "}") == {"9.8": {"patch": "9.8.2", "main": a}}
          and parse_records("{}") == {})
    check("anything else in the file is refused", all(map(refused, (
        "", "[]", "null", "{" + entry() + ", " + entry() + "}", '{"9.8": null}', '{"9.8": {"patch": "9.8.2"}}', *("{" + e + "}" for e in (
            entry(line="9"), entry(patch="9.9.2"), entry(patch="9.8.0"), entry(patch="9.8.2-rc.1"), entry(main=a[:12]),
            entry(main="main"), entry(more=', "note": "x"')))))))
    if (Path(__file__).parent / "patch-records.json").exists():
        check("the record file next to this script is well-formed", not refused((Path(__file__).parent / "patch-records.json").read_text()))
    print("patch-line: self-test " + ("FAILED" if failures else "passed."))
    return 1 if failures else 0


def main(argv: list[str]) -> int:
    commands = {"next": (cmd_next, 1), "status": (cmd_status, 1), "release-branch": (cmd_release_branch, 2), "open-mr": (cmd_open_mr, 2),
                "mr-ready": (cmd_mr_ready, 2), "port": (cmd_port, 3), "judged": (cmd_judged, 3), "docs-deploy-check": (cmd_docs_deploy_check, 0),
                "tag-jobs": (cmd_tag_jobs, 0), "lock-changes": (cmd_lock_changes, 1)}
    try:
        if argv == ["--self-test"]:
            return _self_test()
        if argv == ["public-refs"]:
            out = cmd_public_refs(sys.stdin.buffer.read().decode(errors="replace"))
        elif argv[:1] == ["candidates"] and len(argv) > 1 and set(argv[2:]) <= {"--all", "--json"}:
            out = cmd_candidates(*argv[1:])
        elif argv and argv[0] in commands and len(argv) == commands[argv[0]][1] + 1:
            out = commands[argv[0]][0](*argv[1:])
        else:
            print(__doc__, file=sys.stderr)
            return 2
    except (Stop, OSError, KeyError, TypeError, AttributeError) as exc:
        print(f"Error: {exc if isinstance(exc, Stop) else repr(exc)}", file=sys.stderr)
        return 1
    if out:
        print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
