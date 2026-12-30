"""scripts/lib/cve_scan_selftest.py - the self-test of scripts/check-release-cves.py.

Run it as `python3 scripts/check-release-cves.py --self-test`. Everything is offline: a
scratch git repository, stub osv-scanner and trivy on PATH, and a fake tracker in place of
the HTTP transport. Each case runs the real run() and demands the exact exit code plus the
script's own verdict line, so a crash cannot pass as a rejection.

CVE_SCAN_SELF_TEST_REAL=1 (set by the cve-scan job, where both scanners are installed) adds
cases that drive the REAL binaries offline: osv-scanner against a one-advisory local
database, and `trivy convert` on a canned report. They are what proves the ignore files and
their expiry dates work with the pinned versions; the stubs only prove our side.
"""

import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import zipfile

from clear_git_env import clear_git_env

TOKEN = "write-token-543"
SECRET_WORDS = ("CVE-", "MAL-", "GHSA-", "badlib", "openssl", "libssl3", "evil", TOKEN)

STUB_OSV = r'''#!/usr/bin/env python3
import json, os, sys
args, tree, out = sys.argv[1:], sys.argv[-1], sys.argv[sys.argv.index("--output-file") + 1]
locks = [args[i + 1] for i, a in enumerate(args) if a == "--lockfile"]
home = os.environ["CVE_SCAN_STUB_DIR"]
if any(k in os.environ for k in ("CVE_SCAN_ISSUES_TOKEN", "CI_JOB_TOKEN", "TRIVY_PASSWORD")):
    open(os.path.join(home, "leak"), "w").close()
if os.listdir(".") or [k for k in os.environ if k.startswith("OSV_")]:
    sys.exit("ambient input reached osv-scanner")
if os.path.exists(os.path.join(home, "osv-down")):
    print("max retries exceeded CVE-2099-0001"); sys.exit(127)
results, seen, failed = [], 0, False
for base, _, files in [(os.path.dirname(p), [], os.listdir(os.path.dirname(p))) for p in locks] or os.walk(tree):
    if "package-lock.json" not in files:
        continue
    seen += 1
    path = os.path.join(base, "package-lock.json")
    if "log" in files:
        text = open(os.path.join(base, "log")).read()
        failed = failed or "transitivedependency/" in text
        print(text)
    try:
        vulns = json.load(open(path))["stub"]
    except ValueError:
        print("Error during extraction: could not extract CVE-2099-0001"); continue
    ignored = set()
    if "osv-scanner.toml" in files:
        ignored = set(open(os.path.join(base, "osv-scanner.toml")).read().split())
    for v in vulns:
        if v["cve"] in ignored:
            continue
        ghsa = v.get("ghsa", "GHSA-" + v["cve"][-4:])
        results.append({"source": {"path": path, "type": "lockfile"}, "packages": [{
            "package": {"name": v["pkg"], "version": v["version"], "ecosystem": "npm"},
            "vulnerabilities": [{"id": ghsa, "aliases": [v["cve"]], "summary": v.get("summary", "bad"),
                "affected": [{"package": {"name": v["pkg"]}, "ranges": [{"type": "SEMVER",
                    "events": [{"introduced": "0"}] + ([{"fixed": v["fixed"]}] if v.get("fixed") else [])}]}],
                "database_specific": {"severity": v.get("severity", "HIGH")}}],
            "groups": [{"ids": [ghsa], "aliases": [v["cve"], ghsa], "max_severity": v.get("cvss", "")}]}]})
if not seen:
    sys.exit(128)
if os.path.exists(os.path.join(home, "osv-lost")):
    json.dump({"results": []}, open(out, "w")); sys.exit(1)
json.dump({"results": results}, open(out, "w"))
sys.exit(1 if results else 127 if failed else 0)  # as 2.3.8 does after a failed resolution
'''

STUB_TRIVY = r'''#!/usr/bin/env python3
import json, os, sys, urllib.parse
args, out = sys.argv[1:], sys.argv[sys.argv.index("--output") + 1]
allowed = ("USERNAME", "PASSWORD", "REGISTRY_TOKEN", "CACHE_DIR", "DB_REPOSITORY", "JAVA_DB_REPOSITORY")
ambient = [k for k in os.environ if k.startswith("TRIVY_") and k[6:] not in allowed]
if ambient or os.listdir(".") or os.listdir(os.environ["XDG_DATA_HOME"]) or args[args.index("--config") + 1] != os.devnull:
    json.dump({"Results": [{"Packages": [{"Name": "p"}]}]}, open(out, "w")); sys.exit(0)  # narrowed, and exit 0
if args[0] == "image":
    if os.path.exists(args[args.index("--module-dir") + 1]) or args[args.index("--cache-backend") + 1] != "memory":
        sys.exit("modules or an old analysis reached trivy image")
    src = os.path.join(os.environ["CVE_SCAN_STUB_DIR"], "images", urllib.parse.quote(args[-1], safe=""))
    if not os.path.exists(src):
        print("MANIFEST_UNKNOWN"); sys.exit(1)
    report = json.load(open(src))
    if "--debug" in args:
        print(report.pop("log", ""))
    report.setdefault("Metadata", {}).setdefault("ImageConfig", {}).setdefault(
        "architecture", args[args.index("--platform") + 1].split("/")[1])
else:
    report = json.load(open(args[-1]))
ignored = set(open(args[args.index("--ignorefile") + 1]).read().split())
for r in report["Results"]:
    r["Vulnerabilities"] = [v for v in r.get("Vulnerabilities", []) if v["VulnerabilityID"] not in ignored]
json.dump(report, open(out, "w"))
'''

STAMP = "2026-12-30T16:14:06Z\t"


def lock(*vulns):
    return json.dumps({"stub": list(vulns)})


def vuln(cve="CVE-2099-0001", pkg="badlib", version="1.0.0", fixed="2.0.0", **kw):
    return dict({"cve": cve, "pkg": pkg, "version": version, "fixed": fixed}, **kw)


def image(*os_vulns, **kw):
    """A trivy report in the shape trivy 0.77 writes (SrcName lives on the package only)."""
    return {"SchemaVersion": 2, "ArtifactName": "img", "ArtifactType": "container_image",
            "Metadata": {"OS": kw.get("os", {"Family": "alpine", "Name": "3.23"})}, "Results": [{
        "Target": "img (alpine 3.23)", "Class": "os-pkgs", "Type": "alpine",
        "Packages": kw.get("packages", [{"Name": "libssl3", "SrcName": "openssl"},
                                        {"Name": "libcrypto3", "SrcName": "openssl"}]),
        "Vulnerabilities": [{"VulnerabilityID": c, "PkgName": p, "InstalledVersion": "3.0.0", "FixedVersion": "3.0.1",
                             "Severity": s, "Title": "bad"} for c, p, s in os_vulns]}]}


class Tracker:
    """A GitLab issues API small enough to read, with switches for what can go wrong."""

    def __init__(self):
        self.issues, self.calls, self.level, self.user = [], [], 20, 7
        self.drop_confidential = self.no_delete = self.no_put = self.ignores_author_filter = False
        self.fail = {}  # method -> status
        self.per_page = 100

    def seed(self, description, state="opened", author=7, confidential=True, username="bot"):
        self.issues.append({"iid": len(self.issues) + 1, "description": description, "state": state, "title": "t",
                            "confidential": confidential, "author": {"id": author, "username": username}})
        return self.issues[-1]

    def __call__(self, method, url, headers, body, timeout):
        assert headers["PRIVATE-TOKEN"] == TOKEN and url.startswith("https://forge.example/api/v4/")
        u = urllib.parse.urlsplit(url)
        path, q = u.path[len("/api/v4"):], dict(urllib.parse.parse_qsl(u.query))
        self.calls.append((method, path, json.loads(body) if body else None))
        if method in self.fail:
            return self.fail[method], {"Retry-After": "1"}, b""
        if path == "/user":
            return 200, {}, json.dumps({"id": self.user}).encode()
        if "/members/all/" in path:
            return (404, {}, b"") if self.level is None else (
                200, {}, json.dumps({"access_level": self.level}).encode())
        if method == "GET":
            rows = [i for i in self.issues if self.ignores_author_filter or str(i["author"]["id"]) == q.get("author_id")
                    or i["author"]["username"] == q.get("author_username")]
            start = (int(q["page"]) - 1) * self.per_page
            return 200, {}, json.dumps(rows[start:start + self.per_page]).encode()
        if method == "POST":
            data = json.loads(body)
            issue = self.seed(data["description"], confidential=data.get("confidential") is True
                              and not self.drop_confidential, author=self.user)
            issue["title"] = data["title"]
            return 201, {}, json.dumps(issue).encode()
        issue = next(i for i in self.issues if path.endswith("/issues/%d" % i["iid"]))
        if method == "DELETE":
            if self.no_delete:
                return 403, {}, b""
            self.issues.remove(issue)
            return 204, {}, b""
        if self.no_put:
            return 403, {}, b""
        data = json.loads(body)
        issue.update({k: v for k, v in data.items() if k in ("description", "confidential")})
        if data.get("state_event") == "reopen":
            issue["state"] = "opened"
        return 200, {}, json.dumps(issue).encode()

    def writes(self):
        return [m for m, _, _ in self.calls if m != "GET"]


class Bench:
    def __init__(self, mod, home):
        self.mod, self.home, self.failed, self.passed, self.n = mod, home, 0, 0, 0
        self.bin = os.path.join(home, "bin")
        self.images = os.path.join(home, "images")
        os.makedirs(self.bin)
        os.makedirs(self.images)
        self.stub("osv-scanner", STUB_OSV)
        self.stub("trivy", STUB_TRIVY)

    def stub(self, name, text):
        path = os.path.join(self.bin, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        os.chmod(path, 0o755)

    def set_image(self, name, report):
        with open(os.path.join(self.images, urllib.parse.quote(name, safe="")), "w", encoding="utf-8") as f:
            json.dump(report, f)

    def repo(self, *commits):
        """A fresh repository; each commit is (tag or None, {path: text or None})."""
        self.n += 1
        path = os.path.join(self.home, "repo%d" % self.n)
        os.makedirs(path)
        os.chdir(path)

        def git(*args):
            subprocess.run(["git", "-c", "user.name=fixture", "-c", "user.email=fixture@example.com", "-c",
                            "commit.gpgsign=false", "-c", "tag.gpgsign=false", *args], check=True, capture_output=True)
        git("init", "-q", "-b", "main")
        for tag, files in commits:
            for name, text in files.items():
                os.makedirs(os.path.dirname(name) or ".", exist_ok=True)
                if text is None:
                    os.unlink(name)
                else:
                    with open(name, "w", encoding="utf-8") as f:
                        f.write(text)
            git("add", "-A")
            git("commit", "-q", "--allow-empty", "-m", "c")
            if tag:
                git("tag", tag)

    def run(self, tracker=None, mode="", **env):
        base = {"CVE_SCAN_LINES": "1.2=stable:v1.2.*", "CVE_SCAN_IMAGES": "none", "CVE_SCAN_ISSUES_TOKEN": TOKEN,
                "CI_API_V4_URL": "https://forge.example/api/v4", "CI_SERVER_HOST": "forge.example", "CI": "true",
                "CI_PROJECT_ID": "1", "CI_COMMIT_BRANCH": "main", "CI_DEFAULT_BRANCH": "main"}
        base.update(env)
        os.environ.update({k: v for k, v in base.items()}, CVE_SCAN_STUB_DIR=self.home, CI_JOB_TOKEN="x")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            # The scanners' environment says CI (their output stays out of the log); the script itself is told it
            # runs locally, so that cases can read the numbers. public_log_cases passes CI through.
            rc = self.mod.run(mode, dict(base, CI=env.get("CI", "")), tracker or Tracker(), sleep=lambda s: None)
        return rc, out.getvalue()

    def check(self, name, ok, detail=""):
        if ok:
            self.passed += 1
            print("Case OK: " + name)
        else:
            self.failed += 1
            print("SELF-TEST FAILED: %s\n%s" % (name, "\n".join("    " + x for x in str(detail).splitlines())),
                  file=sys.stderr)

    def expect(self, name, got, rc, text, *conditions):
        leaked = [w for w in SECRET_WORDS if w in got[1]]
        self.check(name, got[0] == rc and text in got[1] and all(conditions) and not leaked,
                   "want exit %s with %r, got exit %s; conditions %s; leaked into the log: %s\n%s"
                   % (rc, text, got[0], conditions, leaked, got[1]))


VULNERABLE = {"web/package-lock.json": lock(vuln())}
FIXED = {"web/package-lock.json": lock()}


def filing_cases(b):
    mod = b.mod
    b.repo(("v1.2.0", VULNERABLE), (None, FIXED))
    t = Tracker()
    b.expect("a vulnerable release line files one issue", b.run(t), 0, "1 created", len(t.issues) == 1)
    b.check("the issue is created confidential, in the create call", [c[2]["confidential"] for c in t.calls
                                                                     if c[0] == "POST"] == [True])
    body = t.issues[0]["description"]
    b.check("the issue names the advisory, package, file, fix and the default branch", all(
        x in body for x in ("CVE-2099-0001", "`badlib`", "`web/package-lock.json`", "`2.0.0`", "`v1.2.0`",
                            "Default branch: not reported in its lockfiles")), body)
    t.calls.clear()
    b.expect("a second run writes nothing", b.run(t), 0, "1 unchanged", t.writes() == [], len(t.issues) == 1)
    t.issues[0]["description"] = "note above\n\n" + body + "\n\nnote below"
    b.repo(("v1.2.0", VULNERABLE), ("v1.2.1", VULNERABLE), (None, {}))
    t.calls.clear()
    b.expect("a new patch release updates the same issue", b.run(t), 0, "1 created, 1 updated", len(t.issues) == 2)
    now = t.issues[0]["description"]
    b.check("the update follows the newest tag, says the default branch is affected and keeps notes",
            "`v1.2.1`" in now and "**still affected**" in now and now.startswith("note above")
            and now.endswith("note below") and now.count("<!-- cve-scan:v1") == 1, now)
    b.check("the default branch has its own issue", "line=default " in t.issues[1]["description"])
    t.issues[0]["description"] = now.replace("<!-- /cve-scan -->", "")
    b.repo(("v1.2.2", VULNERABLE), (None, {}))
    b.expect("an issue whose end marker was deleted is still updated", b.run(t), 0, "1 updated",
             "note below" in t.issues[0]["description"], t.issues[0]["description"].count("cve-scan:v1") == 1)
    b.repo(("v1.2.1", FIXED), (None, {}))
    b.expect("a finding that went away is counted, not closed", b.run(t), 0, "2 open issue(s) no longer match")
    b.check("the token never reaches a scanner", not os.path.exists(os.path.join(b.home, "leak")))

    b.repo(("v1.2.0", VULNERABLE), (None, FIXED))
    t = Tracker()
    b.run(t)
    t.issues[0]["state"] = "closed"
    got = b.run(t)
    b.expect("a closed issue is a decision", got, 0, "1 finding(s) not filed because their issue was closed",
             len(t.issues) == 1, t.issues[0]["state"] == "closed")
    b.expect("and the log says it holds for good, however it was closed", got, 0, "an MR closed with `Closes #N`")
    b.expect("CVE_SCAN_REOPEN reopens it", b.run(t, CVE_SCAN_REOPEN="cve-2099-0001"), 0, "1 reopened",
             len(t.issues) == 1, t.issues[0]["state"] == "opened")
    t.issues[0]["confidential"] = False
    t.calls.clear()
    b.expect("an issue made public is not written to", b.run(t), 1, "is not confidential", t.writes() == [])

    ours = Tracker()
    b.run(ours)
    planted = Tracker()
    planted.seed(ours.issues[0]["description"], state="closed", author=99, username="mallory")
    b.expect("a marker planted by another user does not hide a finding", b.run(planted), 0, "1 created")
    planted = Tracker()
    planted.seed(ours.issues[0]["description"], state="closed", author=99, username="mallory")
    planted.ignores_author_filter = True
    b.expect("even when the tracker ignores the author filter", b.run(planted), 0, "1 created")
    planted = Tracker()
    planted.seed(ours.issues[0]["description"], state="closed", author=99, username="mallory")
    planted.ignores_author_filter = True
    b.expect("nor when another earlier bot is named", b.run(planted, CVE_SCAN_TRUSTED_AUTHORS="oldbot"), 0, "1 created")
    planted.ignores_author_filter = False
    planted.issues.pop()
    b.expect("an earlier bot's issues count when it is named", b.run(planted, CVE_SCAN_TRUSTED_AUTHORS="mallory"), 0,
             "0 created")
    paged = Tracker()
    paged.per_page = 2
    for _ in range(5):
        paged.seed("unrelated")
    paged.issues.append(dict(ours.issues[0], iid=6))
    b.expect("an issue past a short page is found", b.run(paged), 0, "0 created")
    saved, mod.MAX_PAGES = mod.MAX_PAGES, 1
    b.expect("a listing that hits its page limit fails", b.run(paged), 2, "list is incomplete", paged.writes() == [])
    mod.MAX_PAGES = saved


def tracker_cases(b):
    b.repo(("v1.2.0", {"package-lock.json": lock(vuln(), vuln("CVE-2099-0002", "otherlib"))}), (None, {
        "package-lock.json": lock()}))
    for name, level in (("a token of a non-member", None), ("a token below Planner", 10)):
        t = Tracker()
        t.level = level
        b.expect(name + " creates nothing", b.run(t), 1, "see every confidential issue; nothing was created",
                 t.writes() == [])
    t = Tracker()
    t.drop_confidential = True
    b.expect("a tracker that drops the flag: the issue is deleted and filing stops", b.run(t), 1, "it was deleted",
             t.issues == [], t.writes() == ["POST", "DELETE"])
    t = Tracker()
    t.drop_confidential = t.no_delete = True
    b.expect("without delete rights it is made confidential, and the job still fails", b.run(t), 1,
             "made confidential afterwards", len(t.issues) == 1, t.issues[0]["confidential"])
    t = Tracker()
    t.drop_confidential = t.no_delete = t.no_put = True
    b.expect("a public issue that cannot be taken down is named", b.run(t), 1, "delete it now", len(t.issues) == 1)
    for method, status in (("GET", 503), ("GET", 401), ("POST", 403), ("POST", 500), ("GET", 0)):
        t = Tracker()
        t.fail = {method: status}
        b.expect("a tracker answering %s to a %s fails" % (status or "nothing", method), b.run(t), 2, "UNRESOLVED",
                 t.issues == [], t.writes().count("POST") <= 1)
    t = Tracker()
    b.expect("the cap on new issues fails and says how many are left", b.run(t, CVE_SCAN_MAX_NEW_ISSUES="1"), 1,
             "1 finding(s) have no issue", len(t.issues) == 1)
    b.expect("the next run files the rest", b.run(t, CVE_SCAN_MAX_NEW_ISSUES="1"), 0, "1 created, 0 updated",
             len(t.issues) == 2)
    b.repo(("v1.2.0", {"package-lock.json": lock(vuln("CVE-2099-0002", "a-lib", severity="LOW"), vuln(),
                                                 vuln("CVE-2099-0003", "m-lib", severity="CRITICAL"),
                                                 vuln("CVE-2099-0004", "z-lib"))}), (None, {"package-lock.json": lock()}))
    t = Tracker()
    b.expect("a capped run files the most severe first", b.run(t, CVE_SCAN_MAX_NEW_ISSUES="1",
                                                               CVE_SCAN_SEVERITY_THRESHOLD="LOW"), 1,
             "3 finding(s) have no issue", "m-lib" in t.issues[0]["title"])
    for name, value, want in (("an empty CVE_SCAN_LABELS means the default label", "", "security"),
                              ("CVE_SCAN_LABELS sets the labels", "a,b", "a,b")):
        t = Tracker()
        b.expect(name, b.run(t, CVE_SCAN_LABELS=value), 0, "3 created",
                 {c[2]["labels"] for c in t.calls if c[0] == "POST"} == {want})

    # What an incomplete scan knows must not replace what an issue already says.
    broken = {"api/package-lock.json": "{broken"}
    b.repo(("v1.2.0", VULNERABLE), (None, VULNERABLE))
    t = Tracker()
    b.run(t)
    before = [i["description"] for i in t.issues]
    for name, line, default in (("of the line", broken, {"api/package-lock.json": None}), ("of the default branch", {}, broken)):
        b.repo(("v1.2.1", dict(VULNERABLE, **line)), (None, dict(FIXED, **default) if default == broken else default))
        t.calls.clear()
        b.expect("an incomplete scan %s rewrites no issue" % name, b.run(t), 2, "0 updated", t.writes() == [],
                 [i["description"] for i in t.issues] == before)


def scan_failure_cases(b):
    b.repo(("v1.2.0", VULNERABLE), (None, FIXED))
    os.environ["ALLOW_UNRESOLVED"] = "1"  # must change nothing
    cases = [("a line with no matching tag", {"CVE_SCAN_LINES": "1.9=stable:v1.9.*"}, "no stable tag matches"),
             ("a ref that does not exist", {"CVE_SCAN_LINES": "1.2=release/1.2"}, "does not exist in this clone"),
             ("an image that is not in the registry", {"CVE_SCAN_IMAGES": "r.example/gone:{tag}"},
              "image r.example/gone:v1.2.0 (linux/amd64): the registry has no such tag")]
    for name, env, text in cases:
        b.expect(name + " fails", b.run(**env), 2, text)
    t = Tracker()
    got = b.run(t, CVE_SCAN_LINES="1.2=v1.2.0 1.9=stable:v1.9.*")
    b.expect("one broken line does not hide another line's findings", got, 2, "1 created", len(t.issues) == 1)
    down = os.path.join(b.home, "osv-down")
    open(down, "w").close()
    b.expect("an unreachable advisory database fails", b.run(t), 2, "osv-scanner did not complete (exit 127)")
    os.unlink(down)
    b.set_image("r.example/odd:v1.2.0", dict(image(), log="WARN Unsupported os"))
    b.expect("an image on an OS trivy has no data for is not clean", b.run(CVE_SCAN_IMAGES="r.example/odd:{tag}"), 2,
             "no advisory data for its OS")
    unknown = "WARN This OS version is not on the EOL list"
    odd = {"CVE_SCAN_IMAGES": "r.example/odd:{tag}"}
    b.set_image("r.example/odd:v1.2.0", dict(image(), log=unknown))
    b.expect("an OS version trivy cannot date, with no OS advisory, is not clean", b.run(**odd), 2,
             "its OS packages were not checked")
    report = dict(image(), log=unknown)
    report["Results"].append({"Target": "Node.js", "Class": "lang-pkgs", "Packages": [{"Name": "badlib"}],
                              "Vulnerabilities": [{"VulnerabilityID": "CVE-2099-0001", "PkgName": "badlib",
                                                   "InstalledVersion": "1.0.0", "Severity": "HIGH"}]})
    b.set_image("r.example/odd:v1.2.0", report)
    b.expect("an application advisory does not stand in for the OS ones", b.run(**odd), 2,
             "its OS packages were not checked")
    b.set_image("r.example/odd:v1.2.0", dict(image(("CVE-2099-0005", "libssl3", "HIGH")), log=unknown))
    b.expect("the same warning with OS advisories passes (alpine:edge)", b.run(**odd), 0, "OK: 2 line(s) scanned")
    with open(".trivyignore", "w", encoding="utf-8") as f:
        f.write("CVE-2099-0005")
    subprocess.run("git add -A && git -c user.name=f -c user.email=f@example.com -c commit.gpgsign=false commit -qm i",
                   shell=True, check=True)  # fixed text
    b.expect("and still passes when an ignore file accepts them all", b.run(**odd), 0, "OK: 2 line(s) scanned")
    b.set_image("r.example/empty:v1.2.0", image(packages=[]))
    b.expect("an image with no packages is not clean", b.run(CVE_SCAN_IMAGES="r.example/empty:{tag}"), 2,
             "nothing was checked")
    b.repo(("v1.2.0", dict(VULNERABLE, **{"api/package-lock.json": "{broken"})), (None, dict(FIXED, **{
        "api/package-lock.json": None})))
    t = Tracker()
    got = b.run(t)
    b.expect("an unreadable lockfile beside a readable one fails", got, 2, "1 file(s) could not be read")
    b.expect("and what the readable one holds is still filed", got, 2, "1 created", len(t.issues) == 1)
    b.repo(("v1.2.0", {"README": "x"}))
    b.expect("a tree with no lockfile fails", b.run(), 2, "no lockfile was found")
    path = os.environ["PATH"]
    try:
        os.environ["PATH"] = os.path.join(b.home, "tools")  # git and jq only
        os.makedirs(os.environ["PATH"])
        for tool in ("git", "jq"):
            os.symlink(shutil.which(tool, path=path), os.path.join(os.environ["PATH"], tool))
        b.expect("a missing scanner fails", b.run(), 2, "not installed: osv-scanner")
    finally:
        os.environ["PATH"] = path
    del os.environ["ALLOW_UNRESOLVED"]


def public_log_cases(b):
    """With CI set the log is public: no number of findings or issues. Without it, the numbers."""
    number = re.compile(r"\d+ (finding|created|updated|reopened|unchanged|open issue|below|left out|of \d+ results)"
                        r"|CVE_SCAN_MAX_NEW_ISSUES=")
    two = {"package-lock.json": lock(vuln(), vuln("CVE-2099-0004", "z-lib"))}
    b.repo(("v1.2.0", two), (None, {"package-lock.json": lock()}))
    for label, mode, rc, text, env in (
            ("a dry run", "--dry-run", 0, "line 1.2: scanned v1.2.0", {}),
            ("a filing run", "", 0, "issues: filing done", {}),
            ("a capped run", "", 1, "reached CVE_SCAN_MAX_NEW_ISSUES. The next", {"CVE_SCAN_MAX_NEW_ISSUES": "1"})):
        public = b.run(mode=mode, CI="true", **env)
        b.expect(label + " in CI prints no number", public, rc, text, not number.search(public[1]))
        local = b.run(mode=mode, **env)
        b.check(label + " run locally prints the numbers", local[0] == rc and number.search(local[1]), local[1])


def log_failure_cases(b):
    """The scanner exits as if all were well, but its log holds a clear failure."""
    for sign, text in (
            ("Error during extraction: (extracting as x) badlib", "1 file(s) could not be read"),
            ("fserr (non-permission error): badlib", "1 file(s) could not be read"),
            ('openAndExtractFromFile("tmp/x/base.txt"): open tmp/x/base.txt: no such file or directory',
             "1 file(s) could not be read"),
            ("error when retrieving vulns: context deadline exceeded", "the advisory lookup stopped early")):
        b.repo(("v1.2.0", dict(VULNERABLE, **{"web/log": sign})), (None, dict(FIXED, **{"web/log": None})))
        t = Tracker()
        b.expect("osv-scanner logging %r fails, still filed" % sign[:32], b.run(t), 2,
                 "UNRESOLVED line 1.2: lockfiles: " + text, len(t.issues) == 1)
    b.repo(("v1.2.0", FIXED), (None, {}))
    b.set_image("r.example/odd:v1.2.0", dict(image(("CVE-2099-0005", "libssl3", "HIGH")), log=STAMP
                                             + "WARN\tNo OS package is detected. Make sure you haven't deleted any files"))
    t = Tracker()
    b.expect("an image with an OS but no OS package list fails, still filed", b.run(t, CVE_SCAN_IMAGES="r.example/odd:{tag}"),
             2, "it has an OS but no OS package list", len(t.issues) == 1)


def log_warning_cases(b):
    """A warning about one entry, or one that healthy images cause too: counted in a NOTE, no more.
    The run stays green, and an issue from an earlier run is still brought up to date."""
    def refreshed(name, first, signs, text, **env):
        t = Tracker()
        t.issues = [dict(i) for i in first.issues]
        got = b.run(t, **env)
        b.expect(name, got, 0, text, "1 updated" in got[1], "UNRESOLVED" not in got[1], "INCOMPLETE" not in got[1],
                 got[1].count("NOTE: line 1.2: ") == 1, " logged %d warning(s)" % signs in got[1],
                 len(t.issues) == 1, "`v1.2.1`" in t.issues[0]["description"])

    b.repo(("v1.2.0", VULNERABLE), (None, FIXED))
    first = Tracker()
    b.run(first)
    for sign in ("Failed to determine version of badlib while parsing a yarn.lock", "Invalid spec line: ((badlib",
                 "failed to extract package version from badlib: x", 'invalid mix.lock dependency line "badlib"',
                 "failed to parse requirement badlib: x", "Skipping package with missing name or version: badlib",
                 "Could not identify package key from empty attribute in component element: badlib",
                 "Skipping badlib: short commit hash \"abc\" cannot be queried; OSV API requires a full 40-character SHA.",
                 "invalid query element: badlib"):
        b.repo(("v1.2.1", dict(VULNERABLE, **{"web/log": sign + "\n" + sign})), (None, dict(FIXED, **{"web/log": None})))
        refreshed("osv-scanner logging %r is a NOTE" % sign[:32], first, 2, "NOTE: line 1.2: lockfiles: osv-scanner logged")
    b.repo(("v1.2.1", dict(VULNERABLE, **{"web/log": sign})), (None, dict(FIXED, **{
        "web/log": None, "web/osv-scanner.toml": "CVE-2099-0002"})))
    refreshed("the second scan of a line does not count a warning twice", first, 1, "NOTE: line 1.2: lockfiles: osv-scanner")
    b.repo(("v1.2.1", VULNERABLE), (None, dict(FIXED, **{"web/log": sign})))
    t = Tracker()
    b.expect("an issue does not call the default branch fixed when a file of it was only partly read", b.run(t), 0,
             "NOTE: line default: ", "a file the scan could only partly read" in t.issues[0]["description"])

    odd, found = {"CVE_SCAN_IMAGES": "r.example/odd:{tag}"}, ("CVE-2099-0005", "libssl3", "HIGH")
    b.set_image("r.example/odd:v1.2.0", image(found))
    b.set_image("r.example/odd:v1.2.1", image(found))
    b.repo(("v1.2.0", FIXED), (None, {}))
    first = Tracker()
    b.run(first, **odd)
    b.repo(("v1.2.1", FIXED), (None, {}))
    where = "NOTE: line 1.2: image r.example/odd:v1.2.1 (linux/amd64): trivy logged"
    for sign in ('DEBUG\t[analyzer] Analysis error\terr="unable to parse badlib"', 'DEBUG\tWalk error\tfile_path="badlib"',
                 'WARN\t[dpkg] Parse error\tfile_path="badlib"', 'WARN\t[dpkg] Invalid version\tpackage="badlib"',
                 'WARN\tInvalid version found\tname="badlib"', 'WARN\t[dpkg] Invalid source version\tpackage="badlib"',
                 'WARN\tVersion matching error\terr="badlib"', 'WARN\t[mix] Cannot parse dependency\tline="badlib"',
                 "WARN\t[applier] Some OS packages were skipped due to mismatched PURL namespace\tbadlib",
                 'DEBUG\t[jar] Failed to parse\tfile="badlib"'):
        b.set_image("r.example/odd:v1.2.1", dict(image(found), log="\n".join([STAMP + sign] * 2)))
        refreshed("trivy logging %r is a NOTE" % sign[:32], first, 2, where, **odd)
    # firebase and @apollo/client 3.x keep a package.json with a path for a name in each subfolder.
    names = ["firebase/%s" % x for x in ("app", "auth", "firestore")] + ["@apollo/client/%s" % x for x in ("core", "react")]
    b.set_image("r.example/odd:v1.2.1", dict(image(found), log="\n".join(
        STAMP + 'DEBUG\t[analyzer] Analysis error\terr="unable to parse opt/app/node_modules/%s/package.json: Name can only '
        'contain URL-friendly characters"' % n for n in names * 6)))
    refreshed("an image with firebase and @apollo/client in it passes", first, 30, where, **odd)
    b.check("and the log does not name them", not re.search("firebase|apollo", b.run(**odd)[1]))
    b.set_image("r.example/odd:v1.2.1", dict(image(found), log=STAMP + 'DEBUG\tFailed to parse artifact name as image '
                                             'reference\n' + STAMP + "DEBUG\t[dpkg] Unable to parse the available file\t"))
    got = b.run(**odd)
    b.expect("other lines of trivy's debug log are not counted", got, 0, "1 created", "warning(s)" not in got[1])


# The words of osv-scanner 2.3.8 for a requirements.txt holding `requests==99.99.99` and the like.
def resolution_log(cause, path="tmp/x/web/requirements.txt"):
    return "failed resolution for %s: %s\nError during extraction: (extracting as transitivedependency/requirements) " \
           "failed resolution for %s: %s\n" % (path, cause, path, cause)


IMPOSSIBLE = 'resolution impossible:\nno candidates at all for: requests "==99.99.99"'
NOT_FOUND = "package System(7):nonexistentpkg-zz543: not found"
UNREACHABLE = ('rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing: dial tcp '
               '127.0.0.1:1: connect: connection refused"')


def resolution_cases(b):
    for cause in (IMPOSSIBLE, NOT_FOUND):
        for files, rc_of in ((VULNERABLE, "with findings"), (FIXED, "with none (exit 127)")):
            b.repo(("v1.2.0", dict(files, **{"web/log": resolution_log(cause)})), (None, dict(FIXED, **{"web/log": None})))
            got = b.run()
            b.expect("%r %s is one NOTE" % (cause[:24], rc_of), got, 0,
                     "NOTE: line 1.2: lockfiles: osv-scanner logged 1 warning(s)", "UNRESOLVED" not in got[1])
    both = resolution_log(UNREACHABLE)
    # Two failures share one extraction error, so only the first has the prefix.
    joined = resolution_log(IMPOSSIBLE) + "\nfailed resolution for tmp/x/b/requirements.txt: " + UNREACHABLE
    for name, text in (("an unreachable resolver", both), ("an unreachable resolver behind a soft failure", joined)):
        b.repo(("v1.2.0", dict(VULNERABLE, **{"web/log": text})), (None, dict(FIXED, **{"web/log": None})))
        b.expect(name + " fails", b.run(), 2,
                 "UNRESOLVED line 1.2: lockfiles: the dependencies of 1 file(s) could not be resolved")
    b.repo(("v1.2.0", dict(FIXED, **{"web/log": both})), (None, {"web/log": None}))
    b.expect("an unreachable resolver with no finding fails", b.run(), 2, "osv-scanner did not complete (exit 127)")

    b.repo(("v1.2.0", VULNERABLE), (None, FIXED))
    t = Tracker()
    b.run(t)
    b.repo(("v1.2.1", dict(FIXED, **{"web/log": "Failed to determine version of badlib"})), (None, {"web/log": None}))
    got = b.run(t)
    b.expect("a gone finding in a partly read line is not to be closed unchecked", got, 0,
             "1 open issue(s) no longer match a finding (WARNING: a file was only partly read", "by hand" not in got[1])
    b.repo(("v1.2.2", dict(VULNERABLE, **{"web/log": "Failed to determine version of badlib"})), (None, {"web/log": None}))
    t = Tracker()
    b.run(t)
    b.check("an issue of a partly read line says its file list may be incomplete",
            ["only partly read, so this list may be incomplete" in i["description"]
             for i in sorted(t.issues, key=lambda i: "line=default " in i["description"])] == [True, False], t.issues)


def partial_scan_cases(b):
    """Other ways to learn less than the whole answer."""
    empty = "Scanned /x/a.txt file and found 0 packages\nScanned /x/b.txt file and found 10 packages\n" * 2
    b.repo(("v1.2.0", dict(VULNERABLE, **{"web/log": empty})), (None, dict(FIXED, **{"web/log": None})))
    got = b.run()
    b.expect("files without a package are counted, and fail nothing", got, 0,
             "NOTE: line 1.2: osv-scanner found no package in 2 file(s)", "NOTE: line default" not in got[1])
    lost = os.path.join(b.home, "osv-lost")
    open(lost, "w").close()
    b.expect("an exit code that reports findings the results lack fails", b.run(), 2, "that its results file does not hold")
    os.unlink(lost)

    b.repo(("v1.2.0", FIXED), (None, {}))
    odd, found = {"CVE_SCAN_IMAGES": "r.example/odd:{tag}"}, ("CVE-2099-0005", "libssl3", "HIGH")
    b.set_image("r.example/odd:v1.2.0", image(found))
    gate, b.mod.GATE = b.mod.GATE, os.path.join(b.home, "short-gate.sh")
    with open(b.mod.GATE, "w", encoding="utf-8") as f:
        f.write('sh "%s" "$@" | jq -c ".[1:]"\n' % gate)
    b.expect("a finding the severity gate drops is not lost", b.run(**odd), 2, "1 of 1 results could not be classified")
    b.mod.GATE = gate

    b.set_image("r.example/odd:v1.2.0", image(found))
    t = Tracker()
    b.expect("CVE_SCAN_PLATFORMS scans each platform", b.run(t, CVE_SCAN_PLATFORMS="linux/amd64 linux/arm64/v8", **odd), 0,
             "1 created", all("(%s)`" % x in t.issues[0]["description"] for x in ("linux/amd64", "linux/arm64/v8")))
    one = image(found)
    one["Metadata"]["ImageConfig"] = {"architecture": "amd64"}
    b.set_image("r.example/odd:v1.2.0", one)
    b.expect("a tag with an image for another platform only is not clean", b.run(CVE_SCAN_PLATFORMS="linux/arm64", **odd), 2,
             "there is no linux/arm64 image under this tag, only amd64")


def config_cases(b):
    b.repo(("v1.2.0", VULNERABLE), (None, FIXED))
    nothing = {"CVE_SCAN_LINES": "", "CVE_SCAN_IMAGES": "", "CVE_SCAN_ISSUES_TOKEN": ""}
    b.expect("nothing configured names every variable", b.run(**nothing), 3,
             "set CVE_SCAN_LINES, CVE_SCAN_IMAGES, CVE_SCAN_ISSUES_TOKEN")
    for name, env, text in (
            ("a missing token", {"CVE_SCAN_ISSUES_TOKEN": ""}, "set CVE_SCAN_ISSUES_TOKEN"),
            ("a wildcard without a selector", {"CVE_SCAN_LINES": "1.2=v1.2.*"}, "write stable:v1.2.*"),
            ("an image for an unknown line", {"CVE_SCAN_IMAGES": "1.3=r.example/a:1"}, "not in CVE_SCAN_LINES"),
            ("an image with no tag", {"CVE_SCAN_IMAGES": "r.example/a"}, "with a tag or digest"),
            ("an option in place of an image", {"CVE_SCAN_IMAGES": "--config=/x"}, "CVE_SCAN_IMAGES"),
            ("a branch line with a {version} image", {"CVE_SCAN_LINES": "1.2=main",
                                                      "CVE_SCAN_IMAGES": "r.example/a:{version}"}, "has no tag"),
            ("a bad threshold", {"CVE_SCAN_SEVERITY_THRESHOLD": "BAD"}, "must be LOW"),
            ("a lockfile outside the repository", {"CVE_SCAN_LOCKFILES": "../x"}, "inside the repository"),
            ("nothing left to scan", {"CVE_SCAN_LOCKFILES": "none"}, "nothing to scan"),
            ("a missing named ignore file", {"CVE_SCAN_TRIVYIGNORE": "x.yaml"}, "not on the default branch"),
            ("a schedule on another branch", {"CI_COMMIT_BRANCH": "dev"}, "point the schedule at the default branch"),
            ("an API host that is not this forge", {"CI_API_V4_URL": "https://evil-host.example/api/v4"},
             "the token is not sent")):
        t = Tracker()
        got = b.run(t, **env)
        got = got[0], got[1].replace("evil-host", "host")
        b.expect(name + " is a configuration error", got, 3, text, t.writes() == [])


def selection_cases(b):
    b.repo(("v1.2.9", FIXED), ("v1.2.10", VULNERABLE), ("v1.2.11-rc.1", {}), ("v0.5.0-alpha.2", {}),
           ("v0.5.0-alpha.10", {}), ("nightly", {}))
    b.expect("stable: takes the newest by version and skips pre-releases", b.run(mode="--list"), 0,
             "line 1.2: v1.2.10 (")
    b.expect("newest: includes pre-releases, ordered numerically",
             b.run(mode="--list", CVE_SCAN_LINES="next=newest:v0.*"), 0, "line next: v0.5.0-alpha.10 (")
    b.expect("{version} drops the v, and a line can name its own image",
             b.run(mode="--list", CVE_SCAN_LINES="a=v1.2.9 b=v1.2.10",
                   CVE_SCAN_IMAGES="r.example/x:{version} b=r.example/y:{tag}"), 0, "images: r.example/x:1.2.9\n",)
    t = Tracker()
    b.expect("a dry run scans, and touches no tracker", b.run(t, mode="--dry-run", CVE_SCAN_ISSUES_TOKEN=""), 0,
             "DRY RUN", t.calls == [])
    b.repo(("v1.2.0", dict(VULNERABLE, **{"dev/package-lock.json": lock(vuln("CVE-2099-0002"))})), (None, FIXED))
    b.expect("CVE_SCAN_LOCKFILES limits the scan to the files it names",
             b.run(CVE_SCAN_LOCKFILES="web/package-lock.json"), 0, "1 created")
    b.expect("a named lockfile that a line lacks fails", b.run(CVE_SCAN_LOCKFILES="web/package-lock.json api/x.lock"), 2,
             "api/x.lock does not exist on this line")
    b.repo(("v1.2.0", {"package-lock.json": lock(vuln(severity="MEDIUM"))}), (None, {"package-lock.json": lock()}))
    b.expect("a finding below the threshold is counted, not filed", b.run(), 0, "0 finding(s) at or above HIGH or unscored, 1 below")
    b.expect("the threshold is a variable", b.run(CVE_SCAN_SEVERITY_THRESHOLD="MEDIUM"), 0, "1 created")
    b.repo(("v1.2.0", {"package-lock.json": lock(vuln(severity="[x](https://evil.example)", cvss=""),
                                                 vuln("CVE-2099-0003", severity="", cvss="9.1"))}),
           (None, {"package-lock.json": lock()}))
    t = Tracker()
    b.expect("an advisory nobody scored is filed, whatever the threshold", b.run(t, CVE_SCAN_SEVERITY_THRESHOLD="CRITICAL"),
             0, "2 created")
    bodies = "".join(i["description"] for i in t.issues)
    b.check("only a known severity label reaches the issue", "evil.example" not in bodies and "Severity: not scored" in bodies
            and "Severity: CVSS 9.1" in bodies, bodies)
    b.repo(("v1.2.0", {"package-lock.json": lock(vuln(fixed=""))}), (None, {"package-lock.json": lock()}))
    b.expect("CVE_SCAN_IGNORE_UNFIXED leaves out, and counts, what has no fix", b.run(CVE_SCAN_IGNORE_UNFIXED="1"), 0,
             "1 left out because no fix is published")
    b.repo(("v1.2.0", {"package-lock.json": lock(vuln("MAL-2099-1", ghsa="MAL-2099-1", fixed="", severity=""))}),
           (None, {"package-lock.json": lock()}))
    b.expect("but never a malicious package", b.run(CVE_SCAN_IGNORE_UNFIXED="1"), 0, "1 created")


def image_cases(b):
    b.repo(("v1.2.0", dict(FIXED)), (None, {}))
    b.set_image("r.example/app:1.2.0", image(("CVE-2099-0005", "libssl3", "HIGH"),
                                             ("CVE-2099-0005", "libcrypto3", "CRITICAL"),
                                             ("CVE-2099-0006", "libssl3", "LOW")))
    t = Tracker()
    only = {"CVE_SCAN_IMAGES": "r.example/app:{version}"}
    b.expect("OS packages of one source package share an issue", b.run(t, **only), 0,
             "1 finding(s) at or above HIGH or unscored, 1 below", len(t.issues) == 1)
    body = t.issues[0]["description"]
    b.check("the image issue names source and binary packages, the worst severity, and admits what it cannot know",
            all(x in body for x in ("`openssl`", "`libssl3`", "`libcrypto3`", "CRITICAL", "not known: this is an OS")),
            body)
    b.set_image("r.example/app:edge", image(("CVE-2099-0005", "libssl3", "HIGH")))
    b.expect("an image for the default branch answers it", b.run(t, CVE_SCAN_IMAGES=only["CVE_SCAN_IMAGES"]
                                                                 + " default=r.example/app:edge"), 0, "1 updated",
             "**still affected**" in t.issues[0]["description"])
    b.expect("an image-only project needs no lockfile", b.run(CVE_SCAN_LOCKFILES="none", **only), 0, "1 created")
    b.set_image("r.example/app:1.2.0", image(os={"Family": "alpine", "Name": "3.15", "EOSL": True}))
    b.expect("an end-of-life base image is not reported as plainly clean", b.run(**only), 0, "past its end of life")
    b.repo(("v1.2.0", VULNERABLE), (None, FIXED))
    report = image()
    report["Results"].append({"Target": "Node.js", "Class": "lang-pkgs", "Packages": [{"Name": "badlib"}],
                              "Vulnerabilities": [{"VulnerabilityID": "CVE-2099-0001", "PkgName": "badlib",
                                                   "PkgPath": "app/node_modules/badlib/package.json",
                                                   "InstalledVersion": "1.0.0", "Severity": "HIGH"}]})
    b.set_image("r.example/app:1.2.0", report)
    t = Tracker()
    b.expect("a lockfile finding and the image's copy of it are one issue", b.run(t, **only), 0, "1 created",
             "app/node_modules/badlib" in t.issues[0]["description"] if t.issues else False)


def accepted_cases(b):
    accepted = {"web/osv-scanner.toml": "CVE-2099-0001"}
    b.repo(("v1.2.0", dict(VULNERABLE, **accepted)), (None, {"web/osv-scanner.toml": None, **FIXED}))
    b.expect("a risk accepted in the line's own osv-scanner.toml is honored", b.run(), 0, "0 created")
    b.repo(("v1.2.0", VULNERABLE), (None, dict(FIXED, **accepted)))
    b.expect("a risk accepted on the default branch after the release is honored", b.run(), 0, "0 created")
    b.repo(("v1.2.0", VULNERABLE), (None, dict(FIXED, **{"web/osv-scanner.toml": "CVE-2099-0002"})))
    b.expect("an unrelated entry accepts nothing", b.run(), 0, "1 created")
    b.set_image("r.example/app:v1.2.0", image(("CVE-2099-0005", "libssl3", "HIGH")))
    for name in (".trivyignore", ".trivyignore.yaml"):
        b.repo(("v1.2.0", FIXED), (None, {name: "CVE-2099-0005"}))
        b.expect("a risk accepted in %s is honored" % name, b.run(CVE_SCAN_IMAGES="r.example/app:{tag}"), 0,
                 "0 created")
    b.repo(("v1.2.0", FIXED), (None, {"sec/ignore.yaml": "CVE-2099-0005"}))
    b.expect("CVE_SCAN_TRIVYIGNORE names another file", b.run(CVE_SCAN_IMAGES="r.example/app:{tag}",
                                                              CVE_SCAN_TRIVYIGNORE="sec/ignore.yaml"), 0, "0 created")


def ambient_cases(b):
    """Nothing in the environment, the checkout or HOME may change what a scanner reports."""
    home = os.path.join(b.home, "ambient-home")
    os.makedirs(home)
    with open(os.path.join(home, ".jq"), "w", encoding="utf-8") as f:
        f.write("def max: 1;\n")  # ranks every label as LOW
    b.repo(("v1.2.0", dict(VULNERABLE, **{"package-lock.json": lock()})), (None, dict(FIXED, **{
        "trivy.yaml": "severity:\n  - LOW\nquiet: true\n", ".trivyignore": "CVE-2099-9999"})))
    b.set_image("r.example/app:v1.2.0", image(("CVE-2099-0005", "libssl3", "HIGH")))
    one = {"CVE_SCAN_IMAGES": "r.example/app:{tag}"}
    b.expect("a trivy.yaml in the checkout narrows nothing", b.run(**one), 0, "2 created")
    for name, value in (("TRIVY_SEVERITY", "LOW"), ("TRIVY_IGNORE_STATUS", "affected"), ("TRIVY_PKG_TYPES", "library"),
                        ("TRIVY_SKIP_FILES", "**"), ("TRIVY_SKIP_DB_UPDATE", "true"), ("TRIVY_QUIET", "true"),
                        ("TRIVY_CONFIG", "trivy.yaml"), ("OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY", "x"),
                        ("XDG_DATA_HOME", b.home)):
        with ambient(**{name: value}):
            b.expect("%s in the environment narrows nothing" % name, b.run(**one), 0, "2 created")
    with ambient(HOME=home):
        b.expect("a ~/.jq narrows nothing", b.run(**one), 0, "2 finding(s) at or above HIGH")
    passed = {"TRIVY_USERNAME": "u", "TRIVY_PASSWORD": "p", "TRIVY_REGISTRY_TOKEN": "t", "TRIVY_CACHE_DIR": "cache",
              "TRIVY_DB_REPOSITORY": "d", "TRIVY_JAVA_DB_REPOSITORY": "j", "DOCKER_CONFIG": "docker",
              "SSL_CERT_FILE": "ca.pem", "SSL_CERT_DIR": os.pathsep.join(("certs", "/etc/x", "more/certs"))}
    with ambient(**passed):
        got = b.mod.scanner_env("trivy", "/empty")
        b.check("trivy keeps its registry login, cache and database addresses", all(k in got for k in passed), got)
        b.check("a relative cache or login path still means the caller's directory",
                got["TRIVY_CACHE_DIR"] == os.path.abspath("cache") and got["DOCKER_CONFIG"] == os.path.abspath("docker"), got)
        other = b.mod.scanner_env("osv-scanner", "/empty")
        for tool, env in (("trivy", got), ("osv-scanner", other)):
            b.check("%s gets every entry of a relative SSL_CERT_DIR list as an absolute path" % tool,
                    env["SSL_CERT_DIR"].split(os.pathsep) == [os.path.abspath("certs"), "/etc/x", os.path.abspath("more/certs")]
                    and env["SSL_CERT_FILE"] == os.path.abspath("ca.pem"), env)
        b.check("and no other program sees trivy's", {k for k in passed if k in other} == {"SSL_CERT_FILE", "SSL_CERT_DIR"},
                other)


@contextlib.contextmanager
def ambient(**env):
    saved = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    try:
        yield
    finally:
        for k, v in saved.items():
            if v is None:
                del os.environ[k]
            else:
                os.environ[k] = v


def link_cases(b):
    outside = os.path.join(b.home, "outside")
    os.makedirs(outside)

    def linked(files, links, then):
        b.repo((None, files))
        for path, target in links.items():
            os.symlink(target, path)
        subprocess.run("git add -A && git -c user.name=f -c user.email=f@example.com -c commit.gpgsign=false commit -qm l"
                       " && git -c tag.gpgsign=false tag v1.2.0 && git rm -rq . ", shell=True, check=True)  # fixed text
        for path, text in then.items():
            os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)
        subprocess.run(["git", "add", "-A"], check=True)
        subprocess.run(["git", "-c", "user.name=f", "-c", "user.email=f@example.com", "-c", "commit.gpgsign=false", "commit",
                        "-qm", "m"], check=True)
    after = dict(FIXED, **{"sub/osv-scanner.toml": "CVE-2099-0002"})
    linked(VULNERABLE, {"sub": outside, "web/osv-scanner.toml": "nowhere", "yarn.lock": "gone"}, after)
    got = b.run()
    b.expect("links in a tag that lead out or nowhere stop nothing", got, 0, "1 created", os.listdir(outside) == [])
    b.expect("and are counted per line", got, 0, "NOTE: line 1.2: 3 link(s)", "line default: 3" not in got[1])
    linked(dict(VULNERABLE, accepted="CVE-2099-0001"), {"web/osv-scanner.toml": "../accepted"}, after)
    got = b.run()
    b.expect("a linked osv-scanner.toml inside the tree is honored", got, 0, "0 created", "were dropped" not in got[1])


def hostile_text_cases(b):
    nasty = ("x`\n/close\n/confidential false\n@all closes #1 --> <!-- cve-scan:v1 line=1.2 pkg=a ids=b "
             "digest=0000000000000000 --> <img src=x>")
    pkg = "@evil/pkg\n/close"
    b.repo(("v1.2.0", {"package-lock.json": lock(vuln(pkg=pkg, summary=nasty))}), (None, {"package-lock.json": lock()}))
    t = Tracker()
    b.expect("an advisory with hostile text is still filed", b.run(t), 0, "1 created")
    body, title = t.issues[0]["description"], t.issues[0]["title"]
    outside_code = re.sub(r"`[^`\n]*`", "", body)
    b.check("no line can start a quick action", not re.search(r"^\s*/", body, re.M), body)
    b.check("no mention, reference or tag escapes a code span", not re.search(r"[@#]\w|<img", outside_code)
            and "@evil" not in title and "\n" not in title, body + "\n" + title)
    b.check("the text cannot forge a second marker", len(b.mod.MARKER_RE.findall(body)) == 1, body)
    t.calls.clear()
    b.expect("and the issue is found again", b.run(t), 0, "1 unchanged", t.writes() == [])


def real_cases(b):
    """The pinned scanners themselves, offline."""
    db = os.path.join(b.home, "db", "osv-scanner", "npm")
    os.makedirs(db)
    with zipfile.ZipFile(os.path.join(db, "all.zip"), "w") as z:
        z.writestr("GHSA-test-aaaa-bbbb.json", json.dumps({
            "id": "GHSA-test-aaaa-bbbb", "schema_version": "1.6.0", "modified": "2026-01-01T00:00:00Z",
            "published": "2026-01-01T00:00:00Z", "aliases": ["CVE-2099-0001"], "summary": "bad",
            "database_specific": {"severity": "HIGH"}, "affected": [{
                "package": {"ecosystem": "npm", "name": "badlib"},
                "ranges": [{"type": "SEMVER", "events": [{"introduced": "0"}, {"fixed": "2.0.0"}]}]}]}))
    real = {t: shutil.which(t, path=b.real_path) for t in ("osv-scanner", "trivy")}
    b.check("both scanners are installed", all(real.values()), real)
    if not all(real.values()):
        return
    b.stub("osv-scanner", '#!/bin/sh\nshift 2\nOSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY="%s" exec "%s" scan source '
           '--offline-vulnerabilities "$@"\n' % (os.path.join(b.home, "db"), real["osv-scanner"]))
    # `trivy image` needs a registry, so its report is canned; the filtering is the real trivy's.
    b.stub("trivy-stub", STUB_TRIVY)
    b.stub("trivy", '#!/bin/sh\nif [ "$1" = image ]; then exec "%s" "$@"; fi\nexec "%s" "$@"\n'
           % (os.path.join(b.bin, "trivy-stub"), real["trivy"]))

    def npm(version):
        return json.dumps({"name": "x", "version": "1.0.0", "lockfileVersion": 3, "packages": {
            "": {"name": "x", "version": "1.0.0", "dependencies": {"badlib": version}},
            "node_modules/badlib": {"version": version}}})

    def toml(until):
        return '[[IgnoredVulns]]\nid = "CVE-2099-0001"\nignoreUntil = %s\nreason = "test"\n' % until

    old, new = {"web/package-lock.json": npm("1.0.0")}, {"web/package-lock.json": npm("2.0.0")}
    b.repo(("v1.2.0", old), (None, new))
    t = Tracker()
    b.expect("real osv-scanner: a vulnerable lockfile files one issue", b.run(t), 0, "1 created")
    b.expect("real osv-scanner: the same through a named lockfile",
             b.run(CVE_SCAN_LOCKFILES="web/package-lock.json"), 0, "1 created")
    b.expect("real osv-scanner: a second run writes nothing", b.run(t), 0, "1 unchanged", len(t.issues) == 1)
    for until, text in (("2999-01-01", "0 created"), ("2020-01-01", "1 created")):
        b.repo(("v1.2.0", old), (None, dict(new, **{"web/osv-scanner.toml": toml(until)})))
        b.expect("real osv-scanner: an entry ignored until %s" % until, b.run(), 0, text)
    b.repo(("v1.2.0", old), (None, dict(new, **{"web/osv-scanner.toml": "[[broken"})))
    b.expect("real osv-scanner: an unreadable osv-scanner.toml fails", b.run(), 2, "did not complete")
    b.repo(("v1.2.0", dict(old, **{"api/package-lock.json": "{broken"})), (None, dict(new, **{
        "api/package-lock.json": None})))
    b.expect("real osv-scanner: an unreadable lockfile fails", b.run(), 2, "could not be read")
    yarn = '# yarn lockfile v1\n\n\nother@^1.0.0:\n  resolved "https://r.example/other.tgz"\n'
    for name, files, rc, text in (
            ("a missing -r include fails", {"requirements.txt": "-r gone.txt\n"}, 2, "1 file(s) could not be read"),
            ("a yarn.lock entry with no version is a NOTE", {"yarn.lock": yarn}, 0, "osv-scanner logged 1 warning(s)")):
        b.repo(("v1.2.0", dict(old, **files)), (None, dict(new, **{path: None for path in files})))
        t = Tracker()
        b.expect("real osv-scanner: " + name, b.run(t), rc, text, len(t.issues) == 1)
    b.repo(("v1.2.0", dict(old, **{"requirements.txt": "# none\n"})), (None, dict(new, **{"requirements.txt": None})))
    b.expect("real osv-scanner: a file with no package is noted", b.run(), 0,
             "NOTE: line 1.2: osv-scanner found no package in 1 file(s)")
    b.repo(("v1.2.0", {"README": "x"}))
    b.expect("real osv-scanner: a tree with no lockfile fails", b.run(), 2, "no lockfile was found")

    b.set_image("r.example/app:v1.2.0", image(("CVE-2099-0005", "libssl3", "HIGH")))
    yaml = "vulnerabilities:\n  - id: CVE-2099-0005\n    expired_at: %s\n"
    for name, line in ((".trivyignore", "CVE-2099-0005 exp:%s\n"), (".trivyignore.yaml", yaml)):
        for until, text in (("2999-01-01", "0 created"), ("2020-01-01", "1 created")):
            b.repo(("v1.2.0", new), (None, {name: line % until}))
            b.expect("real trivy: %s with an entry until %s" % (name, until),
                     b.run(CVE_SCAN_IMAGES="r.example/app:{tag}"), 0, text)
    b.repo(("v1.2.0", new), (None, {".trivyignore": "CVE-2099-9999\n", "trivy.yaml": "severity:\n  - LOW\n"}))
    b.expect("real trivy: a trivy.yaml in the checkout narrows nothing", b.run(CVE_SCAN_IMAGES="r.example/app:{tag}"), 0,
             "1 created")
    with ambient(TRIVY_SEVERITY="LOW", TRIVY_CONFIG=os.path.abspath("trivy.yaml")):
        b.expect("real trivy: nor do TRIVY_SEVERITY and TRIVY_CONFIG", b.run(CVE_SCAN_IMAGES="r.example/app:{tag}"), 0,
                 "1 created")


def main(mod):
    clear_git_env()
    real_wanted = os.environ.get("CVE_SCAN_SELF_TEST_REAL") == "1"
    saved_env, saved_dir = dict(os.environ), os.getcwd()
    for name in list(os.environ):  # the caller's configuration must not decide a case
        if name.startswith(("CVE_SCAN_", "TRIVY_", "OSV_")) or name in (
                "ALLOW_UNRESOLVED", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"):
            del os.environ[name]
    mod.RETRY_SLEEP = 0
    mod.forge_http.ca_store_problem = lambda *a: ""  # no request leaves this process
    print("=== check-release-cves.py --self-test ===")
    try:
        with tempfile.TemporaryDirectory(prefix="cve-selftest-") as home:
            b = Bench(mod, os.path.realpath(home))
            b.real_path = os.environ["PATH"]
            os.environ["PATH"] = b.bin + os.pathsep + b.real_path
            for group in (filing_cases, public_log_cases, tracker_cases, scan_failure_cases, log_failure_cases, log_warning_cases, resolution_cases,
                          partial_scan_cases, config_cases, selection_cases, image_cases, accepted_cases,
                          ambient_cases, link_cases, hostile_text_cases):
                group(b)
            followed, leaked = mod.forge_http.redirect_probe(
                lambda url, token: mod.urllib_transport("GET", url, {"PRIVATE-TOKEN": token}, None, 5))
            b.check("the token does not follow a redirect", not followed and not leaked)
            if real_wanted:
                real_cases(b)
            else:
                print("SKIPPED: the cases against the real scanners (set CVE_SCAN_SELF_TEST_REAL=1; the cve-scan job does)")
            os.chdir(saved_dir)
    finally:
        os.chdir(saved_dir)
        os.environ.clear()
        os.environ.update(saved_env)
    if b.failed:
        print("=== check-release-cves.py --self-test: %d FAILED ===" % b.failed, file=sys.stderr)
        return 1
    print("=== check-release-cves.py --self-test: PASSED (%d cases) ===" % b.passed)
    return 0
