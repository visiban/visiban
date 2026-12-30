#!/usr/bin/env python3
"""Facts about a release line, for `/patch` and `scripts/release.sh --line` (#3640).

Read-only against the forge: every GitLab call is a `glab api` GET. The only
command that writes is `port`, and it edits two files in the working tree.

    patch-line.py next <X.Y>                 previous tag and next version, tab-separated
    patch-line.py candidates <X.Y> [--json]  what a patch could contain
    patch-line.py release-branch <X.Y> <prev-tag>
                                             check the branch and tag; print the branch tip
    patch-line.py public-refs                refuse confidential issue numbers in stdin
    patch-line.py open-mr <X.Y> <version>    the open release merge request's number, or nothing
    patch-line.py mr-ready <tag> <head>      the merged, green release merge request's number
    patch-line.py port <X.Y> <tag>           docs-versions.mjs and CHANGELOG.md, on a main branch
    patch-line.py --self-test

Fail closed: a git or tracker error, an answer of the wrong shape, or a local
clone that is behind the remote exits 1 with nothing on stdout. "Could not look"
never reads as "nothing there", so a partial candidate list is never printed.

The remote is `origin`, or RELEASE_REMOTE, as in scripts/release.sh. The tags are
read from it with `git ls-remote`, because a clone does not know what it lacks.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import urllib.parse
from pathlib import Path

SECURITY_LABELS = ("security", "security::deferred")
ON_LINE, NOT_ON_LINE, CANNOT_TELL = "on the line", "not on the line", "cannot tell"
_LINE = re.compile(r"(0|[1-9]\d*)\.(0|[1-9]\d*)")
_STABLE = re.compile(r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)")
_PICKED = re.compile(r"cherry[ -]picked from commit ([0-9a-f]{7,40})", re.I)
_ADVISORY = re.compile(r"\b(?:CVE-\d{4}-\d{4,}|GHSA(?:-[0-9a-z]{4}){3})\b", re.I)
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
    found = {int(m[2]) for m in _REF.finditer(text) if m[1] is None or m[1].lower() == "visiban/visiban"}
    found |= {int(n) for rx in (_REF_URL, _REF_WORD) for n in rx.findall(text)}
    for slug in _FRAGMENT.findall(text):
        found |= {int(n) for n in re.findall(r"(?<![0-9A-Za-z])[1-9]\d+(?![0-9A-Za-z])", slug.replace("-", " "))}
    return found


def commits(*rev: str) -> dict[str, dict]:
    """sha -> subject, message and security fragments written, for a range without merges."""
    out = {}
    log = git("log", "--no-merges", "--format=%x1e%H%x1f%s%x1f%B%x1f", "--name-status", *rev)
    for chunk in log.split("\x1e")[1:]:
        sha, subject, body, files = chunk.split("\x1f", 3)
        rows = [row.split("\t") for row in files.split("\n") if "\t" in row]
        fragments = [r[-1] for r in rows if r[0][0] != "D" and r[-1].startswith("changelog.d/")
                     and r[-1].endswith(".security.md")]
        out[sha] = {"subject": subject, "body": body, "fragments": fragments}
    return out


def patch_ids(shas) -> dict[str, str]:
    """sha -> patch-id. A commit with an empty diff has none and is left out."""
    if not shas:
        return {}
    diff = git("show", "--no-color", "--no-ext-diff", "--no-textconv", *shas)
    pairs = (row.split() for row in git("patch-id", "--stable", stdin=diff).splitlines())
    return {sha: pid for pid, sha in pairs}


def security_entries(changelog: str) -> list[str]:
    out, inside = [], False
    for row in changelog.splitlines():
        if row.startswith("#"):
            inside = row.strip() == "### Security"
        elif inside and row.startswith("- "):
            out.append(row[2:].strip())
        elif inside and row.strip() and out:
            out[-1] += " " + row.strip()
    return out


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


def on_line_state(found: dict[str, dict], number: int | None, line: dict[str, dict],
                  ids: dict[str, str], line_ids: set[str]) -> tuple[str, str]:
    """Whether a fix is on the line, and the evidence. Without proof it is never `on the line`."""
    if not found:
        return CANNOT_TELL, "no commit on main names it"
    picked = {p for c in line.values() for p in _PICKED.findall(c["body"])}
    proof = {}
    for sha in found:
        if any(sha.startswith(p) for p in picked):
            proof[sha] = "cherry-pick trailer"
        elif ids.get(sha) in line_ids:
            proof[sha] = "same patch-id"
    if len(proof) == len(found):
        return ON_LINE, ", ".join(sorted(set(proof.values())))
    if proof:
        return CANNOT_TELL, f"{len(proof)} of {len(found)} commits are on the line"
    subjects = {c["subject"] for c in found.values()}
    if any(c["subject"] in subjects or (number and number in refs_in(c["body"])) for c in line.values()):
        return CANNOT_TELL, "a commit on the line names it, with no cherry-pick trailer or equal patch"
    return NOT_ON_LINE, "no trace of it on the line"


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

    found: dict[str, dict] = {}

    def add(key: str, signal: str, number: int | None = None, shas=(), text: str = "") -> None:
        c = found.setdefault(key, {"number": number, "signals": [], "commits": set(), "text": text})
        if signal not in c["signals"]:
            c["signals"].append(signal)
        c["commits"].update(shas)

    def add_numbers(numbers, signal: str, shas=()) -> None:
        for n in numbers:
            add(f"#{n}", signal, n, shas)

    # 1. Labels on the tracker.
    cut = urllib.parse.quote(since)
    open_issues = []
    for label in SECURITY_LABELS:
        for issue in api_list(f"projects/:id/issues?scope=all&state=all&labels={label}&updated_after={cut}&per_page=100"):
            if issue.get("state") == "closed" and (issue.get("closed_at") or "9") >= since[:10]:
                add_numbers([issue["iid"]], f"label {label} on a closed issue")
        open_issues += api_list(f"projects/:id/issues?scope=all&state=opened&labels={label}&per_page=100")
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

    # 2. Security fragments added on main, and 3. `### Security` entries the line does not have.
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
            add_numbers(numbers[:1], "Security entry in CHANGELOG.md")
        elif entry[:60] not in fragment_text:
            add(f"entry: {entry[:60]}", "Security entry in CHANGELOG.md", None, (), entry)

    # Every commit on main that names a candidate issue belongs to it.
    for sha, c in on_main.items():
        for n in refs_in(c["body"]):
            if f"#{n}" in found:
                found[f"#{n}"]["commits"].add(sha)

    ids = patch_ids(sorted({s for c in found.values() for s in c["commits"]}))
    line_ids = set(patch_ids(sorted(on_branch)).values())
    named = {s: refs_in(on_main[s]["body"]) for c in found.values() for s in c["commits"] if s in on_main}
    facts = issue_facts({c["number"] for c in found.values() if c["number"]}.union(*named.values()))
    public = {n for n, issue in facts.items() if not issue["confidential"]}
    rows = []
    for key, c in found.items():
        shas = {s: on_main[s] for s in on_main if s in c["commits"]}
        state, why = on_line_state(shas, c["number"], on_branch, ids, line_ids)
        row = {"id": key, "state": state, "why": why, "signals": sorted(c["signals"])}
        issue = facts.get(c["number"]) if c["number"] else None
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
        rows.append(row)
    order = {NOT_ON_LINE: 0, CANNOT_TELL: 1, ON_LINE: 2}
    rows.sort(key=lambda r: (order[r["state"]], r["id"]))
    still_open = {i["iid"]: i for i in open_issues}
    return {
        "line": line, "previous_tag": prev, "main": main, "since": base,
        "release_branch": refs.get(branch_ref), "candidates": rows,
        "open_security_issues": [
            {"id": f"#{n}", "title": None if i.get("confidential") is not False else i.get("title")}
            for n, i in sorted(still_open.items())
        ],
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


def cmd_candidates(line: str, as_json: bool) -> str:
    data = collect(line)
    if as_json:
        return json.dumps(data, indent=2)
    out = [f"Line {line}: last stable tag {data['previous_tag']}, main at {data['main'][:9]}, "
           f"release/{line} {'at ' + data['release_branch'][:9] if data['release_branch'] else 'does not exist yet'}",
           f"{len(data['candidates'])} candidate(s)"]
    for state in (NOT_ON_LINE, CANNOT_TELL, ON_LINE):
        rows = [r for r in data["candidates"] if r["state"] == state]
        out += ["", f"## {state} ({len(rows)})"]
        for r in rows:
            label = r["title"] or ("" if r["visibility"] == "public" else f"({r['visibility']})")
            out.append(f"- {r['id']} {label}".rstrip())
            out.append(f"    found by: {'; '.join(r['signals'])}. {r['why']}")
            out += [f"    {c['sha'][:9]} {c.get('subject', '')}".rstrip() for c in r["commits"]]
    out += ["", f"## open security issues ({len(data['open_security_issues'])})"]
    out += [f"- {i['id']} {i['title'] or '(confidential)'}" for i in data["open_security_issues"]]
    return "\n".join(out)


# ─── Checks around the push and the tag ──────────────────────────────────────


def cmd_public_refs(text: str) -> str:
    """Refuse text that names a confidential issue, or one whose visibility cannot be read.

    A line that starts with `file: ` is a file name, where a bare number counts too.
    """
    allowed = {int(n) for n in re.findall(r"\d+", os.environ.get("RELEASE_PUBLIC_REFS", ""))}
    names = [row for row in text.splitlines() if row.startswith("file: ")]
    numbers = (refs_in(text) | {int(n) for row in names for n in _REF_NAME.findall(row)}) - allowed
    facts = issue_facts(numbers)
    secret = [n for n in sorted(numbers) if n in facts and facts[n]["confidential"]]
    unknown = [n for n in sorted(numbers) if n not in facts]
    problems = []
    if secret:
        problems.append("confidential: " + ", ".join(f"#{n}" for n in secret))
    if unknown:
        problems.append("not returned by GitLab, so possibly confidential: " + ", ".join(f"#{n}" for n in unknown))
    if problems:
        raise Stop("the public text of this release names issues it must not (" + "; ".join(problems) + "). Rewrite the "
                   "commit that has it: a later commit does not take it out of the history that is pushed. Once you know that a number may be public, name it in "
                   'RELEASE_PUBLIC_REFS="<n> <n>"')
    return f"{len(numbers)} issue reference(s) checked, none confidential"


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


# ─── The step on main after the tag ──────────────────────────────────────────


def section(changelog: str, version: str) -> str:
    m = re.search(rf"^## \[{re.escape(version)}\].*?(?=^## \[|\Z)", changelog, re.M | re.S)
    return m[0] if m else ""


def cmd_port(line: str, tag: str, root: Path = Path(".")) -> str:
    """Point the docs version at the patch tag and copy its dated changelog section to main."""
    m = _STABLE.fullmatch(tag)
    if not m or f"{m[1]}.{m[2]}" != check_line(line) or int(m[3]) < 1:
        raise Stop(f"{tag} is not a patch of {line}")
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
    return f"docs-versions.mjs: v{line} is {tag}. CHANGELOG.md has the {version} section."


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
    a, b = "a" * 40, "b" * 40
    fix = {a: {"subject": "fix: x", "body": "fix: x (#5)"}}
    state = lambda line, ids=None, lids=(), found=fix: on_line_state(found, 5, line, ids or {}, set(lids))[0]  # noqa: E731
    check("a cherry-pick trailer proves it", state({b: {"subject": "s", "body": f"(cherry picked from commit {a})"}}) == ON_LINE)
    check("an equal patch-id proves it", state({}, {a: "p"}, ["p"]) == ON_LINE)
    check("the same issue on the line without proof is `cannot tell`", state({b: {"subject": "s", "body": "port (#5)"}}) == CANNOT_TELL)
    check("no commit on main is `cannot tell`", state({}, found={}) == CANNOT_TELL)
    two = {**fix, b: {"subject": "fix: y", "body": "fix: y (#5)"}}
    check("half of the commits on the line is `cannot tell`", state({}, {a: "p"}, ["p"], two) == CANNOT_TELL)
    check("no trace on the line is `not on the line`", state({}) == NOT_ON_LINE)
    check("Security entries are read with their continuation lines, and only those",
          security_entries("### Security\n- one\n  more\n- two\n### Fixed\n- three\n") == ["one more", "two"])
    print("patch-line: self-test " + ("FAILED" if failures else "passed."))
    return 1 if failures else 0


def main(argv: list[str]) -> int:
    commands = {"next": (cmd_next, 1), "release-branch": (cmd_release_branch, 2), "open-mr": (cmd_open_mr, 2),
                "mr-ready": (cmd_mr_ready, 2), "port": (cmd_port, 2)}
    try:
        if argv == ["--self-test"]:
            return _self_test()
        if argv == ["public-refs"]:
            out = cmd_public_refs(sys.stdin.buffer.read().decode(errors="replace"))
        elif argv[:1] == ["candidates"] and len(argv) in (2, 3) and argv[2:] in ([], ["--json"]):
            out = cmd_candidates(argv[1], bool(argv[2:]))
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
