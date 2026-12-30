#!/usr/bin/env python3
"""scripts/check-release-cves.py - scan supported releases for newly published CVEs.

osv-scan runs when somebody opens a merge request, so an advisory published after the
last merge waits for the next one, and a published image is never looked at again. This
runs on the Nightly pipeline schedule (the cve-scan job in .gitlab-ci.yml) and scans:

  - the lockfiles on the default branch and on each supported release line;
  - the published images of each line, OS packages included.

Each advisory at or above the threshold, or with no severity at all, becomes ONE confidential issue per package and
line, updated in place on later runs. It only reports: it never bumps a dependency, cuts
a release or closes an issue.

Usage:
  check-release-cves.py              the scheduled run
  check-release-cves.py --dry-run    scan and print counts (not when CI is set); no token, no tracker access
  check-release-cves.py --list       print the refs and images each line resolves to
  check-release-cves.py --self-test  offline, against stub scanners and a fake tracker

Configure (environment). The first three are required:

  CVE_SCAN_LINES          supported lines, space separated, each NAME=REF. REF is a tag,
                          branch or commit, or a selector over the project's tags:
                            1.2=stable:v1.2.*   newest matching tag, pre-releases skipped
                            next=newest:v*      newest matching tag, pre-releases included
                          `none` scans the default branch only. The default branch is
                          always scanned, as the line named `default`. NAME is part of
                          the issue's identity: rename a line and its issues are filed anew.
  CVE_SCAN_IMAGES         images, space separated. `repo:{tag}` applies to every line;
                          `NAME=image` replaces that list for one line (`default=...` for
                          the default branch, `NAME=none` for a line with no image).
                          Placeholders: {tag} (v1.2.3), {version} (1.2.3), {line}.
                          `none` scans lockfiles only.
  CVE_SCAN_ISSUES_TOKEN   token with the `api` scope and at least the Planner role on
                          this project. Never the job token.

  CVE_SCAN_SEVERITY_THRESHOLD  LOW, MEDIUM, HIGH (default) or CRITICAL
  CVE_SCAN_LOCKFILES      default `auto`: every lockfile and manifest in the tree. Or the paths
                          to scan, space separated; a line that lacks one of them fails. Or
                          `none` (a project that only publishes images)
  CVE_SCAN_PLATFORMS      image platforms, default linux/amd64
  CVE_SCAN_TRIVYIGNORE    accepted-risk files for images, relative to the repository root;
                          default: .trivyignore, .trivyignore.yaml, .trivyignore.yml
  CVE_SCAN_IGNORE_UNFIXED 1 leaves out advisories with no fixed version (counted locally),
                          except malicious-package reports
  CVE_SCAN_LABELS         labels for a new issue, comma separated, default `security`
  CVE_SCAN_MAX_NEW_ISSUES most issues one run may create, default 50. The most severe are
                          filed first, and a run that leaves any out fails.
  CVE_SCAN_REOPEN         advisory IDs whose closed issues are to be reopened
  CVE_SCAN_TRUSTED_AUTHORS  usernames of earlier scan bots whose issues still count

Accepted risks: osv-scanner.toml (next to a lockfile) and the trivyignore files are read by
the scanners themselves, so syntax and expiry are theirs. An entry counts if it is in the
line's own ref OR on the default branch: a release tag cannot be edited, so a risk accepted
after the release can only be recorded on the default branch.

Closed issues: closing an issue records a decision. It is not reopened or filed again unless
CVE_SCAN_REOPEN names the advisory.

Which issues are ours: a hidden marker in the description, on an issue whose AUTHOR is the
token's user (or in CVE_SCAN_TRUSTED_AUTHORS). Without the author check, anyone who can open
an issue could plant a marker and switch a finding off.

Nothing else configures the scanners: no trivy.yaml, no TRIVY_* variable but the registry
login (TRIVY_USERNAME, TRIVY_PASSWORD, TRIVY_REGISTRY_TOKEN), TRIVY_CACHE_DIR and the database
addresses (TRIVY_DB_REPOSITORY, TRIVY_JAVA_DB_REPOSITORY). Any other could narrow a scan that
then looks clean.

The log is public on a public project, so it holds refs and images, never an advisory, a
package, a scanner's own output or, when CI is set, a number of findings or issues (that would
say how exposed a release is). Run --dry-run locally for the numbers. The job must keep no artifacts.

What a green run means: no clear failure. It does NOT mean that every package was checked.
The scanners skip a package entry, and trivy a whole package file, with nothing but a line in
their own log. Healthy images cause such lines too, so they do not fail the run: a NOTE gives
their number per line or image, and the issues are still filed and updated. Only wordings this
script knows are counted, so a partly read file can also pass without a NOTE.

Exit codes:
  0  no clear failure, and every finding at or above the threshold has its issue
  1  an issue could not be filed safely: it would not be confidential, or the cap was hit
  2  UNRESOLVED: a ref, image, scanner, advisory database or the tracker did not answer, a
     lockfile (or a file it includes) could not be read at all, the dependencies of a
     requirements file could not be resolved for a reason that is not its own, or an image
     could not be assessed: an unsupported OS, no OS package list, or no image for the platform.
     What could be scanned is still filed. There is no ALLOW_UNRESOLVED: a nightly job
     nobody watches must not have a quiet way to scan nothing
  3  not configured, or configured wrongly
"""

import collections
import contextlib
import fnmatch
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lib"))
import forge_http  # noqa: E402

GATE = os.path.join(HERE, "osv-severity-gate.sh")
JOB = "cve-scan"
DEFAULT = "default"
RANK = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "MODERATE": 2, "LOW": 1}
TRIVYIGNORES = (".trivyignore", ".trivyignore.yaml", ".trivyignore.yml")
MIN_ACCESS = 15  # Planner: the lowest role that can see and edit every confidential issue
SCAN_TIMEOUT = 1200
MAX_PAGES = 100
# run() turns this off when CI is set: a job log is public, and a number of findings says how
# exposed a released version is (#3639).
SHOW_COUNTS = True
RETRY_SLEEP = 10


class ConfigError(Exception):
    """Exit 3."""


class Unresolved(Exception):
    """Exit 2: something the scan depends on did not answer."""


class Unsafe(Exception):
    """Exit 1: an issue could not be filed as confidential."""


def say(msg):
    print("check-release-cves: " + msg, flush=True)


# --- Configuration ------------------------------------------------------------------

Config = collections.namedtuple(
    "Config", "lines images token threshold lockfiles platforms ignorefiles ignore_unfixed labels max_new reopen authors")

NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
REF_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._/+*?-]*")
IMAGE_RE = re.compile(r"[a-z0-9][A-Za-z0-9._/:@+-]*(?::[A-Za-z0-9_][A-Za-z0-9._-]*|@sha256:[0-9a-f]{64})")


def load_config(env, need_token=True):
    def get(key, default=""):
        return (env.get(key) or "").strip() or default

    required = ["CVE_SCAN_LINES", "CVE_SCAN_IMAGES"] + (["CVE_SCAN_ISSUES_TOKEN"] if need_token else [])
    missing = [k for k in required if not get(k)]
    if missing:
        raise ConfigError("not configured: set %s (see the header of scripts/check-release-cves.py; `none` is a "
                          "valid value for CVE_SCAN_LINES and CVE_SCAN_IMAGES)" % ", ".join(missing))
    lines = collections.OrderedDict()
    for entry in [] if get("CVE_SCAN_LINES") == "none" else get("CVE_SCAN_LINES").split():
        name, sep, ref = entry.partition("=")
        bare = ref.split(":", 1)[1] if ref.startswith(("stable:", "newest:")) else ref
        if not sep or not NAME_RE.fullmatch(name) or not REF_RE.fullmatch(bare):
            raise ConfigError("CVE_SCAN_LINES: %r is not NAME=REF" % entry)
        if bare == ref and re.search(r"[*?]", ref):
            raise ConfigError("CVE_SCAN_LINES: %r has a wildcard; write stable:%s or newest:%s" % (entry, ref, ref))
        if name == DEFAULT or name in lines:
            raise ConfigError("CVE_SCAN_LINES: the line name %r is reserved or repeated" % name)
        lines[name] = ref
    every, own = [], {}
    for entry in [] if get("CVE_SCAN_IMAGES") == "none" else get("CVE_SCAN_IMAGES").split():
        name, sep, image = entry.partition("=")
        if not sep:
            every.append(entry)
        elif name != DEFAULT and name not in lines:
            raise ConfigError("CVE_SCAN_IMAGES: %r names a line that is not in CVE_SCAN_LINES" % entry)
        else:
            own.setdefault(name, [])
            if image != "none":
                own[name].append(image)
    if every and not lines:
        raise ConfigError("CVE_SCAN_IMAGES: %r has no line to apply to; write default=IMAGE" % every[0])
    images = {name: own.get(name, every) for name in lines}
    images[DEFAULT] = own.get(DEFAULT, [])
    threshold = get("CVE_SCAN_SEVERITY_THRESHOLD", "HIGH")
    if threshold not in ("LOW", "MEDIUM", "HIGH", "CRITICAL"):
        raise ConfigError("CVE_SCAN_SEVERITY_THRESHOLD must be LOW, MEDIUM, HIGH or CRITICAL")
    lockfiles = get("CVE_SCAN_LOCKFILES", "auto").split()
    if any(p.startswith(("/", "-")) or ".." in p.split("/") or ":" in p for p in lockfiles):
        raise ConfigError("CVE_SCAN_LOCKFILES must be auto, none, or paths inside the repository")
    lockfiles = [] if lockfiles == ["none"] else lockfiles
    if not lockfiles and not any(images.values()):
        raise ConfigError("CVE_SCAN_LOCKFILES and CVE_SCAN_IMAGES are both none: there is nothing to scan")
    if get("CVE_SCAN_IGNORE_UNFIXED", "0") not in ("0", "1"):
        raise ConfigError("CVE_SCAN_IGNORE_UNFIXED must be 0 or 1")
    if not re.fullmatch(r"[1-9][0-9]{0,3}", get("CVE_SCAN_MAX_NEW_ISSUES", "50")):
        raise ConfigError("CVE_SCAN_MAX_NEW_ISSUES must be a number from 1 to 9999")
    platforms = get("CVE_SCAN_PLATFORMS", "linux/amd64").split()
    if not all(re.fullmatch(r"[a-z0-9]+/[a-z0-9]+(/[a-z0-9]+)?", p) for p in platforms):
        raise ConfigError("CVE_SCAN_PLATFORMS must hold OS/ARCH values, such as linux/amd64")
    token = get("CVE_SCAN_ISSUES_TOKEN")
    why = forge_http.token_problem("CVE_SCAN_ISSUES_TOKEN", token)
    if why:
        raise ConfigError(why)
    return Config(lines, images, token, threshold, lockfiles, platforms, get("CVE_SCAN_TRIVYIGNORE").split(),
                  get("CVE_SCAN_IGNORE_UNFIXED", "0") == "1", get("CVE_SCAN_LABELS", "security"),
                  int(get("CVE_SCAN_MAX_NEW_ISSUES", "50")),
                  {i.upper() for i in get("CVE_SCAN_REOPEN").replace(",", " ").split()},
                  get("CVE_SCAN_TRUSTED_AUTHORS").replace(",", " ").split())


# --- Refs ---------------------------------------------------------------------------

def git(*args, env=None):
    r = subprocess.run(["git", *args], capture_output=True, text=True, env=env, check=False)
    if r.returncode != 0:
        raise Unresolved("git %s failed (exit %d)" % (args[0], r.returncode))
    return r.stdout


def version_key(tag):
    """Sort key for a vX.Y[.Z][-pre] tag by semantic-version precedence, or None."""
    m = re.fullmatch(r"v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?", tag)
    if not m:
        return None
    core = tuple(int(x or 0) for x in m.group(1, 2, 3))
    if m.group(4) is None:
        return core, 1, ()
    return core, 0, tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in m.group(4).split("."))


Ref = collections.namedtuple("Ref", "name sha is_tag")


def resolve(spec):
    kind, sep, pattern = spec.partition(":")
    if sep:
        found = [(version_key(t), t) for t in git("tag", "--list").split()
                 if fnmatch.fnmatchcase(t, pattern) and version_key(t)]
        if kind == "stable":
            found = [f for f in found if f[0][1] == 1]
        if not found:
            raise Unresolved("no %s tag matches %r (a shallow clone has no tags: the job needs GIT_DEPTH 0)"
                             % ("stable" if kind == "stable" else "version", pattern))
        spec = max(found)[1]
        candidates = [("refs/tags/" + spec, True)]
    else:
        candidates = [("refs/tags/" + spec, True), ("refs/remotes/origin/" + spec, False),
                      ("refs/heads/" + spec, False)]
        if re.fullmatch(r"[0-9a-f]{40}", spec):
            candidates.append((spec, False))
    for full, is_tag in candidates:
        r = subprocess.run(["git", "rev-parse", "--verify", "--quiet", full + "^{commit}"],
                           capture_output=True, text=True, check=False)
        if r.returncode == 0:
            return Ref(spec, r.stdout.strip(), is_tag)
    raise Unresolved("ref %r does not exist in this clone" % spec)


def line_images(cfg, name, ref):
    out = []
    for pattern in cfg.images[name]:
        if not ref.is_tag and re.search(r"\{(tag|version)\}", pattern):
            raise ConfigError("line %s is a branch or commit, so %r has no tag to fill in; add %s=IMAGE to "
                              "CVE_SCAN_IMAGES" % (name, pattern, name))
        image = (pattern.replace("{tag}", ref.name).replace("{version}", re.sub(r"^v(?=\d)", "", ref.name))
                 .replace("{line}", name))
        if not IMAGE_RE.fullmatch(image):
            raise ConfigError("CVE_SCAN_IMAGES: %r is not an image reference with a tag or digest" % image)
        out.append(image)
    return out


def export_tree(ref, dest, scratch):
    """Write ref's files to dest; return how many links were dropped. Not `git archive`, which
    drops export-ignore paths."""
    env = dict(os.environ, GIT_INDEX_FILE=os.path.join(scratch, "index-" + ref.sha))
    os.makedirs(dest)
    git("read-tree", ref.sha, env=env)
    git("checkout-index", "--all", "--force", "--prefix=" + os.path.join(dest, ""), env=env)
    # No link survives: a tag cannot be edited, so one bad link in it must neither lead a
    # read or a write out of the tree nor fail every later run. A link to a file inside the
    # tree becomes a copy; a linked directory is scanned where it really is.
    root, links = os.path.realpath(dest), []
    for base, dirs, files in os.walk(dest):
        links += [os.path.join(base, n) for n in dirs + files if os.path.islink(os.path.join(base, n))]
    targets = {path: os.path.realpath(path) for path in links}
    copies, dropped = {}, 0
    for path, target in targets.items():
        inside = target == root or target.startswith(root + os.sep)
        if inside and os.path.isfile(target):
            with open(target, "rb") as f:
                copies[path] = f.read()
        elif not (inside and os.path.isdir(target)):  # leads out or nowhere: nothing behind it is scanned
            dropped += 1
    for path in links:
        os.unlink(path)
    for path, body in copies.items():
        with open(path, "wb") as f:
            f.write(body)
    return dropped


# --- Scanners -----------------------------------------------------------------------

# Every trivy flag is also a TRIVY_* variable, and TRIVY_SEVERITY, TRIVY_SKIP_FILES or
# TRIVY_PKG_TYPES narrows the report with exit 0. So this is a list of what may pass, never of
# what may not: where to find an image or an advisory database, and as whom. A name that
# changes WHAT is reported does not belong here. osv-scanner's one variable names an offline
# database, which this scan never uses.
KEEP_ENV = ("PATH", "HOME", "TMPDIR", "LANG", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy",
            "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "XDG_CACHE_HOME")
KEEP_ENV_TRIVY = ("DOCKER_CONFIG", "TRIVY_USERNAME", "TRIVY_PASSWORD", "TRIVY_REGISTRY_TOKEN", "TRIVY_CACHE_DIR",
                  "TRIVY_DB_REPOSITORY", "TRIVY_JAVA_DB_REPOSITORY")
# These may be relative, and the scanners run elsewhere. SSL_CERT_DIR is a list, as PATH is.
PATH_ENV = ("SSL_CERT_FILE", "SSL_CERT_DIR", "DOCKER_CONFIG", "TRIVY_CACHE_DIR")


def absolute(name, value):
    parts = value.split(os.pathsep) if name == "SSL_CERT_DIR" else [value]
    return os.pathsep.join(os.path.abspath(p) if p else p for p in parts)


def scanner_env(tool, empty):
    """What a child process may see: no CI variable that holds a credential, except trivy's own,
    and nothing that can narrow a report. `empty` is an empty directory: trivy loads modules,
    which may rewrite its results, and plugins from XDG_DATA_HOME or HOME; jq loads ~/.jq."""
    keep = KEEP_ENV + (KEEP_ENV_TRIVY if tool == "trivy" else ())
    env = {k: absolute(k, v) if k in PATH_ENV else v for k, v in os.environ.items()
           if k in keep or k.startswith("CVE_SCAN_STUB_")}
    env["XDG_DATA_HOME"] = empty
    if tool == "jq":
        env["HOME"] = empty
    return env


def run_scanner(argv, out, ok, attempts=2, also_127=None):
    """Run a scanner writing `out`; return (exit code, its log). A failed attempt is
    retried once: registries and advisory mirrors throttle. It runs in an empty directory, so
    no file in the checkout (trivy.yaml, .trivyignore) is read unless argv names it."""
    for attempt in range(1, attempts + 1):
        with contextlib.suppress(FileNotFoundError):
            os.unlink(out)
        try:
            with tempfile.TemporaryDirectory(prefix="cve-scan-empty-") as empty:
                r = subprocess.run(argv, capture_output=True, text=True, errors="replace", cwd=empty,
                                   env=scanner_env(argv[0], empty), timeout=SCAN_TIMEOUT, check=False)
            code, log = r.returncode, r.stdout + r.stderr
        except subprocess.TimeoutExpired:
            code, log = "timeout", ""
        except OSError:
            code, log = "not runnable", ""
        if (code in ok or (code == 127 and also_127 and also_127(log))) and os.path.isfile(out) and os.path.getsize(out):
            return code, log
        if code == 128:  # osv-scanner: nothing to scan; a retry cannot change that
            break
        if attempt < attempts:
            time.sleep(RETRY_SLEEP)
    if not os.environ.get("CI"):
        sys.stderr.write(log[-4000:] + "\n")
    if code == 128:
        raise Unresolved("no lockfile was found (set CVE_SCAN_LOCKFILES to none if this project has none)")
    if "MANIFEST_UNKNOWN" in log:
        raise Unresolved("the registry has no such tag (check {tag} against {version} in CVE_SCAN_IMAGES)")
    raise Unresolved("%s did not complete (exit %s); its output is not shown in CI because it can name advisories: "
                     "run this script locally with --dry-run to see it" % (os.path.basename(argv[0]), code))


def classify(report, threshold):
    """The findings in an OSV-shaped report, banded by scripts/osv-severity-gate.sh."""
    with tempfile.TemporaryDirectory(prefix="cve-scan-empty-") as empty:
        env = dict(scanner_env("jq", empty), OSV_SEVERITY_THRESHOLD=threshold)
        r = subprocess.run(["sh", GATE, "--findings", report], capture_output=True, text=True, env=env, check=False)
    if r.returncode != 0:
        raise Unresolved("the scan's results could not be classified (osv-severity-gate.sh exit %d)" % r.returncode)
    return json.loads(r.stdout)


def normal(name):
    return re.sub(r"[-_.]+", "-", name.lower())


def finding(row, kind, package, where, fixed, summary):
    # Nobody has scored it: a malicious-package entry (MAL-...) never gets a score, and a new
    # advisory often has none yet. The gate calls that a warning; here nobody would see the
    # warning, so it is filed, whatever the threshold.
    unscored = row["cvss"] == "n/a" and row["label"] not in RANK
    return {"kind": kind, "package": package, "ids": set(row["names"]), "fail": row["bucket"] == "FAIL" or unscored,
            "label": row["label"] if row["label"] in RANK else "", "cvss": row["cvss"], "fixed": set(fixed), "summary": summary,
            "where": {where}}


# What a scanner logs, while it exits as if all were well, when it left something out. Read from
# the sources of the pinned versions (scripts/lib/supply-chain-pins.sh); go over their log calls
# again when a pin moves. Two kinds, and a new sign must go to one of them on purpose:
#   *_FAIL  a whole file nobody read, or an advisory lookup that stopped: the line is incomplete.
#   *_NOTE  one entry, or a wording that a healthy tree or image causes too: counted, no more.
# Every trivy wording is a NOTE. "Analysis error" would be the one to fail on, but trivy 0.77 logs
# it for any package.json inside a package whose name npm would not publish (firebase ships some
# 30), so failing on it fails healthy images. An image in which NO layer has a readable OS package list
# still fails: trivy then says that no OS package is detected, and scan_image refuses that. Trivy
# merges the layers, so a list lost in one layer is not seen while another layer has a readable one.
OSV_FAIL_FILE = re.compile(r"Error during extraction|fserr \(|openAndExtractFromFile\(")
OSV_FAIL_LOOKUP = re.compile(r"error when retrieving vulns")  # it keeps the answers it has and goes on
OSV_NOTE = re.compile(
    r"Failed to determine version|failed to extract package version|failed to parse requirement|"
    r"invalid mix\.lock dependency line|Invalid spec line|with missing name or version|Could not identify package key|"
    r"short commit hash|invalid query element")
# osv-scanner logs a failed resolution of a requirements file's transitive dependencies twice, plainly
# and as an extraction error. The prefix is dropped and each (file, cause) is counted once. Only the two
# causes that are the project's own (pins that cannot be met, a package that does not exist) are a
# NOTE; any other, such as an unreachable deps.dev, fails.
OSV_TRANSITIVE = re.compile(
    r"Error during extraction: \(extracting as transitivedependency/[^)\n]*\) (?=failed resolution for )")
OSV_RESOLUTION = re.compile(r"failed resolution for (.*?): (.*)")
OSV_SOFT_CAUSE = re.compile(r"resolution impossible:|package System\(\d+\):\S+: not found")
OSV_EMPTY = re.compile(r"^Scanned .* file and found 0 packages\s*$", re.M)
TRIVY_NOTE = re.compile(
    r"\t(?:\[[^\]\t]*\] )?(?:Analysis error|Walk error|Parse error|Cannot parse|Invalid version|Invalid source version|"
    r"Version matching error|Some OS packages were skipped|Failed to parse\t)")


def read_osv_log(log):
    """(the log without resolution errors' prefix, soft resolution failures, the other ones)."""
    log = OSV_TRANSITIVE.sub("", log)
    failed = set(OSV_RESOLUTION.findall(log))
    soft = sorted(f for f in failed if OSV_SOFT_CAUSE.fullmatch(f[1].strip()))
    return log, soft, sorted(failed.difference(soft))


def only_unresolvable(log):
    """osv-scanner exits 127, not 0, when it reports no vulnerability and a resolution failed. That
    run is complete enough to read only if no other failure sign is in its log."""
    log, soft, hard = read_osv_log(log)
    return bool(soft) and not (hard or OSV_FAIL_FILE.search(log) or OSV_FAIL_LOOKUP.search(log))


def osv_once(tree, scratch, threshold, line):
    out, lockfiles = os.path.join(scratch, "osv.json"), line.lockfiles
    where = ["--recursive", tree]
    if lockfiles != ["auto"]:
        absent = [p for p in lockfiles if not os.path.isfile(os.path.join(tree, p))]
        if absent:
            raise Unresolved("%s does not exist on this line (CVE_SCAN_LOCKFILES)" % ", ".join(absent))
        where = [arg for p in lockfiles for arg in ("--lockfile", os.path.join(tree, p))]
    # --no-call-analysis: with Go on PATH it would build the scanned code and mark advisories uncalled.
    code, log = run_scanner(["osv-scanner", "scan", "source", "--no-ignore", "--no-call-analysis", "go", "--format", "json",
                             "--output-file", out, *where], out, ok=(0, 1), also_127=only_unresolvable)
    log, soft, hard = read_osv_log(log)
    # osv-scanner skips a lockfile it cannot parse and still exits 1 when another one has
    # findings, so the exit code alone would call a partial scan complete. Recorded, not raised:
    # what the other lockfiles hold is still filed.
    line.incomplete("lockfiles: %d file(s) could not be read: a lockfile, or one that a lockfile includes",
                    OSV_FAIL_FILE.findall(log))
    line.incomplete("lockfiles: the advisory lookup stopped early (%d time(s))", OSV_FAIL_LOOKUP.findall(log))
    line.incomplete("lockfiles: the dependencies of %d file(s) could not be resolved", hard)
    line.note("lockfiles: osv-scanner", OSV_NOTE.findall(log) + soft)
    line.empty = len(OSV_EMPTY.findall(log))
    rows = classify(out, threshold)
    if code == 1 and not rows:
        raise Unresolved("osv-scanner reported findings that its results file does not hold")
    with open(out, encoding="utf-8") as f:
        raw = json.load(f)
    details = {}
    for result in raw.get("results") or []:
        for pkg in result.get("packages") or []:
            for v in pkg.get("vulnerabilities") or []:
                for name in [v.get("id")] + (v.get("aliases") or []):
                    details.setdefault((pkg["package"].get("name"), name), v)
    found = {}
    for row in rows:
        fixed, summary = set(), ""
        for name in row["names"]:
            v = details.get((row["pkg"], name)) or {}
            summary = summary or v.get("summary") or ""
            for a in v.get("affected") or []:
                if normal((a.get("package") or {}).get("name") or "") != normal(row["pkg"]):
                    continue
                fixed |= {e["fixed"] for r in a.get("ranges") or [] if r.get("type") != "GIT"
                          for e in r.get("events") or [] if "fixed" in e}
        path = os.path.relpath(os.path.realpath(row["src"]), os.path.realpath(tree))
        found[(path, row["pkg"], row["version"], row["ids"])] = finding(
            row, "lib", row["pkg"], (path, row["pkg"], row["version"]), fixed, summary)
    return found


def tomls(tree):
    out = {}
    for base, _, files in os.walk(tree):
        if "osv-scanner.toml" in files:
            path = os.path.join(base, "osv-scanner.toml")
            with open(path, "rb") as f:
                out[os.path.relpath(path, tree)] = f.read()
    return out


def scan_lockfiles(tree, default_tree, scratch, threshold, line):
    """Findings in `tree` that neither its own osv-scanner.toml files nor the default
    branch's accept. Two scans, not a merged file: the scanner stays the only reader."""
    found = osv_once(tree, scratch, threshold, line)
    # Scan again only when the default branch has something new to say about a directory with
    # findings: resolving a large manifest takes osv-scanner minutes.
    mine, theirs = tomls(tree), tomls(default_tree)
    dirs = {os.path.dirname(key[0]) for key in found}
    differ = [p for p in theirs if os.path.dirname(p) in dirs and mine.get(p) != theirs[p]]
    for path in differ:
        with open(os.path.join(tree, path), "wb") as f:
            f.write(theirs[path])
    if differ:
        again = osv_once(tree, scratch, threshold, line)
        found = {k: v for k, v in found.items() if k in again}
    return list(found.values())


def ignorefiles(cfg, trees):
    out = {}
    for tree in trees:
        for name in cfg.ignorefiles or TRIVYIGNORES:
            path = os.path.join(tree, name)
            if os.path.isfile(path):
                with open(path, "rb") as f:
                    out.setdefault((os.path.splitext(name)[1], f.read()), path)
    return list(out.values())


def trivy_rows(report):
    rows = {}
    for result in report.get("Results") or []:
        for v in result.get("Vulnerabilities") or []:
            rows[(result.get("Target"), v["VulnerabilityID"], v.get("PkgName"), v.get("PkgPath"),
                  v.get("InstalledVersion"))] = (result, v)
    return rows


def trivy_argv(command, *args):
    """No config file: trivy.yaml can narrow a report just as TRIVY_* can."""
    return ["trivy", command, "--config", os.devnull, "--format", "json", *args]


def scan_image(image, platform, ignores, scratch, threshold, line):
    out = os.path.join(scratch, "trivy.json")
    # --debug: trivy logs a package file it could not read at that level only, and exits 0.
    # The memory cache: a layer analyzed earlier is not analyzed, or complained about, again.
    # --module-dir: a relative path in the empty directory trivy runs in, so there is none.
    _, log = run_scanner(trivy_argv(
        "image", "--debug", "--cache-backend", "memory", "--module-dir", "no-modules", "--image-src", "remote",
        "--platform", platform, "--scanners", "vuln", "--skip-version-check", "--no-progress", "--timeout", "15m",
        "--ignorefile", os.devnull, "--output", out, image), out, ok=(0,))
    if "unsupported os" in log.lower():  # trivy warns, lists the packages and exits 0
        raise Unresolved("image %s (%s): trivy has no advisory data for its OS" % (image, platform))
    with open(out, encoding="utf-8") as f:
        report = json.load(f)
    results = report.get("Results") if isinstance(report, dict) else None
    packages = sum(len(r.get("Packages") or []) for r in results or [])
    if not packages:
        raise Unresolved("image %s (%s): trivy found no packages, so nothing was checked" % (image, platform))
    metadata = report.get("Metadata") or {}
    has = (metadata.get("ImageConfig") or {}).get("architecture")
    if has and has != platform.split("/")[1]:  # trivy ignores --platform when a tag holds a single image
        raise Unresolved("image %s: there is no %s image under this tag, only %s (CVE_SCAN_PLATFORMS)"
                         % (image, platform, has))
    where = "image %s (%s): " % (image, platform)
    line.note(where + "trivy", TRIVY_NOTE.findall(log))
    if "No OS package is detected" in log:
        line.incomplete(where + "it has an OS but no OS package list, so its OS packages were not checked")
    system = metadata.get("OS") or {}
    if not system.get("Family"):
        say("NOTE: image %s (%s) has no OS package database; only its application packages were checked"
            % (image, platform))
    if system.get("EOSL"):
        say("WARNING: image %s (%s) is built on an OS release that is past its end of life. Advisories for it may no "
            "longer be published, so a low count is not evidence that it is safe" % (image, platform))
    rows = trivy_rows(report)
    # Debian testing and unstable: trivy 0.77 warns, reports no OS advisory and exits 0. alpine:edge
    # gets the same warning and does report them, so only the empty answer is refused. Judged
    # before the ignore files, which may rightly accept everything.
    if "not on the eol list" in log.lower() and not any(r.get("Class") == "os-pkgs" for r, _ in rows.values()):
        raise Unresolved("image %s (%s): trivy does not know this OS version and reported no OS advisory for it, so "
                         "its OS packages were not checked" % (image, platform))
    for path in ignores:
        kept = os.path.join(scratch, "trivy-kept.json")
        run_scanner(trivy_argv("convert", "--ignorefile", path, "--output", kept, out), kept, ok=(0,), attempts=1)
        with open(kept, encoding="utf-8") as f:
            survivors = trivy_rows(json.load(f))
        rows = {k: v for k, v in rows.items() if k in survivors}
    shaped, info = [], []
    for result, v in rows.values():
        source = next((p.get("SrcName") for p in result.get("Packages") or []
                       if p.get("Name") == v.get("PkgName") and p.get("SrcName")), None)
        kind = "os" if result.get("Class") == "os-pkgs" else "lib"
        target = image if kind == "os" else "%s: %s" % (image, v.get("PkgPath") or result.get("Target"))
        info.append((kind, (kind == "os" and source) or v.get("PkgName") or "unknown",
                     ("image %s (%s)" % (target, platform), v.get("PkgName"), v.get("InstalledVersion")),
                     [x.strip() for x in (v.get("FixedVersion") or "").split(",") if x.strip()], v.get("Title") or ""))
        shaped.append({"source": {"path": str(len(shaped))}, "packages": [{
            "package": {"name": v.get("PkgName"), "version": v.get("InstalledVersion")},
            "vulnerabilities": [{"id": v["VulnerabilityID"], "database_specific": {"severity": v.get("Severity")}}],
            "groups": [{"ids": [v["VulnerabilityID"]], "max_severity": ""}]}]})
    osv_shape = os.path.join(scratch, "trivy-as-osv.json")
    with open(osv_shape, "w", encoding="utf-8") as f:
        json.dump({"results": shaped}, f)
    classified = classify(osv_shape, threshold)
    if len(classified) != len(shaped):
        if not SHOW_COUNTS:
            raise Unresolved("image %s: some results could not be classified" % image)
        raise Unresolved("image %s: %d of %d results could not be classified"
                         % (image, len(shaped) - len(classified), len(shaped)))
    return [finding(row, *info[int(row["src"])]) for row in classified]


def unfixed(f):
    """No fixed version is published. Never said of a malicious package (MAL-...): it has no
    fixed version by nature, and the answer is to remove it."""
    return not f["fixed"] and not any(i.startswith("MAL-") for i in f["ids"])


def severity_key(f):
    cvss = f["cvss"] if isinstance(f["cvss"], (int, float)) else 0
    band = 4 if cvss >= 9 else 3 if cvss >= 7 else 2 if cvss >= 4 else 1 if cvss > 0 else 0
    return max(band, RANK.get(f["label"], 0)), cvss


def same_advisory(f, g):
    """The scanners name an advisory differently (CVE, GHSA), so two findings are the same
    when they are in one package and their ID sets overlap."""
    return g["kind"] == f["kind"] and normal(g["package"]) == normal(f["package"]) and bool(g["ids"] & f["ids"])


def merge(findings):
    """One finding per advisory and package."""
    out = []
    for f in findings:
        same = [g for g in out if same_advisory(f, g)]
        out = [g for g in out if not any(g is s for s in same)]
        for g in same:
            worst = max((f, g), key=severity_key)
            f = dict(f, ids=f["ids"] | g["ids"], fail=f["fail"] or g["fail"], fixed=f["fixed"] | g["fixed"],
                     where=f["where"] | g["where"], summary=g["summary"] or f["summary"], label=worst["label"],
                     cvss=worst["cvss"], package=min(f["package"], g["package"]))
        out.append(f)
    return out


# --- The issue ----------------------------------------------------------------------

MARKER_RE = re.compile(r"<!-- cve-scan:v1 line=(\S+) pkg=(\S+) ids=(\S+) digest=([0-9a-f]{16}) -->")
BLOCK_RE = re.compile(MARKER_RE.pattern + r".*?<!-- /cve-scan -->", re.S)


def clean(text, limit=300):
    """Outside text (advisory summaries, package names, paths) as one inert line.

    One line and never first on it, so no quick action (`/close`) can start there; no `<`,
    `>` or backtick, so it can neither forge our marker nor leave its code span; a
    zero-width space after @ # ! ~ % & $ so it names nobody and links nothing.
    """
    text = "".join(c if c.isprintable() else " " for c in str(text))
    text = re.sub(r"\s+", " ", text).strip().replace("<", "\u2039").replace(">", "\u203a").replace("`", "'")
    text = re.sub(r"([@#!~%&$])", "\\1\u200b", text)
    return text if len(text) <= limit else text[:limit - 1] + "\u2026"


def code(text):
    """A package name, version or path in a code span: left copyable when it holds only
    the characters such values use. GitLab resolves no reference inside a code span."""
    text = str(text)
    return "`%s`" % (text if re.fullmatch(r"[A-Za-z0-9@._/+:~()= -]{1,300}", text) else clean(text) or "?")


def canonical(ids):
    return min(ids, key=lambda i: (not i.startswith("CVE-"), not i.startswith("GHSA-"), i))


def advisory_url(name):
    if re.fullmatch(r"CVE-\d{4}-\d{4,}", name):
        return "https://nvd.nist.gov/vuln/detail/" + name
    return "https://osv.dev/vulnerability/" + urllib.parse.quote(name, safe="")


def quoted(text):
    return urllib.parse.quote(text, safe="")


def marker_key(name, f):
    return quoted(name), quoted("%s:%s" % (f["kind"], normal(f["package"]))), {quoted(i) for i in f["ids"]}


def on_default(f, default):
    """Whether the default branch still has this finding, claiming only what was scanned."""
    if not default.ok:
        return "not known: the scan of the default branch did not complete"
    match = [g for g in default.findings if same_advisory(f, g)]
    if match:
        return "**still affected**, in " + ", ".join(sorted({code(w[0]) for g in match for w in g["where"]}))
    if f["kind"] == "os" and not default.images:
        return "not known: this is an OS package, and no image is configured for the default branch"
    if not default.lockfiles and not default.images:
        return "not known: neither its lockfiles nor an image of it is scanned"
    scanned = " and ".join(["its lockfiles"] * bool(default.lockfiles) + ["its images"] * bool(default.images))
    return "not reported in %s (fixed there, not used there, %s)" % (
        scanned, "an accepted risk, or in a file the scan could only partly read" if default.notes else "or an accepted risk")


def render(line, f, default):
    main = canonical(f["ids"])
    severity = f["label"] or "not scored by the advisory; judge it yourself"
    if isinstance(f["cvss"], (int, float)):
        severity = ("%s (CVSS %s)" % (f["label"], f["cvss"])) if f["label"] else "CVSS %s" % f["cvss"]
    place = "the default branch" if line.name == DEFAULT else (
        "the supported line %s, scanned at %s" % (code(line.name), code(line.ref.name)))
    body = ["%s in %s affects %s." % (code(main), code(f["package"]), place), "", "- Severity: " + severity]
    if f["summary"]:
        body.append("- Summary: `%s`" % clean(f["summary"]))
    body.append("- Advisory: " + advisory_url(main))
    if len(f["ids"]) > 1:
        body.append("- Also known as: " + ", ".join(code(n) for n in sorted(f["ids"]) if n != main))
    body.append("- Fixed in: " + (", ".join(code(v) for v in sorted(f["fixed"])) or "no fixed version is published"))
    if line.name != DEFAULT:
        body.append("- Default branch: " + on_default(f, default))
    body += ["", "Found in:", ""]
    body += ["- %s: %s %s" % (code(w[0]), code(w[1]), code(w[2])) for w in sorted(f["where"], key=str)]
    if line.notes:
        body += ["", "Some files of this line were only partly read, so this list may be incomplete."]
    body += ["", "Filed by the scheduled CVE scan, which rewrites this section when the facts change; notes outside "
             "it are kept. Closing the issue records a decision: the scan does not reopen it. To accept the risk "
             "with an expiry date, use the scanner's own ignore file."]
    text = "\n".join(body)
    name, pkg, ids = marker_key(line.name, f)
    digest = hashlib.sha256(text.encode()).hexdigest()[:16]
    block = "<!-- cve-scan:v1 line=%s pkg=%s ids=%s digest=%s -->\n\n%s\n\n<!-- /cve-scan -->" % (
        name, pkg, ",".join(sorted(ids)), digest, text)
    title = "Security: %s in %s (%s)" % (clean(main, 60), clean(f["package"], 120), clean(line.name, 60))
    return title, block, digest


# --- The tracker --------------------------------------------------------------------

def urllib_transport(method, url, headers, body, timeout):
    """(status, headers, bytes); status 0 for no complete response."""
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with forge_http.open_url(req, timeout) as r:
            return r.status, dict(r.headers.items()), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers.items()), b""
    except Exception:  # noqa: BLE001 - its text could quote the URL or a header; the status says enough
        return 0, {}, b""


class Tracker:
    def __init__(self, api, project, token, transport=urllib_transport, sleep=time.sleep):
        self.base = "%s/projects/%s" % (api, quoted(project))
        self.api, self.token, self.transport, self.sleep = api, token, transport, sleep

    def call(self, method, url, data=None, ok=(200,)):
        headers = {"PRIVATE-TOKEN": self.token, "Accept": "application/json"}
        body = None
        if data is not None:
            body = json.dumps(data).encode()
            headers["Content-Type"] = "application/json"
        for attempt in range(1, 5):
            status, got, raw = self.transport(method, url, headers, body, 30)
            if status in ok:
                try:
                    return status, json.loads(raw) if raw else None
                except ValueError:
                    raise Unresolved("the tracker's answer to a %s is not JSON" % method) from None
            # A create that got no answer may have worked: retrying it could file a second
            # issue. The next run finds the first one by its marker.
            if attempt == 4 or not (status == 429 or (method != "POST" and (status == 0 or status >= 500))):
                break
            after = {k.lower(): v for k, v in got.items()}.get("retry-after", "")
            self.sleep(min(int(after), 60) if after.isdigit() else 2 ** attempt)
        raise Unresolved("the tracker answered HTTP %s to a %s" % (status or "nothing", method))

    def check_access(self):
        """The token's user ID, once it is known to see every confidential issue.

        A lower role still creates confidential issues (GitLab does not drop the flag) but does
        not see all of them, and an issue the scan cannot see is filed again.
        """
        _, me = self.call("GET", self.api + "/user")
        if not isinstance(me, dict) or not isinstance(me.get("id"), int):
            raise Unresolved("the tracker did not say whose token this is")
        status, member = self.call("GET", "%s/members/all/%d" % (self.base, me["id"]), ok=(200, 404))
        if status == 404 or not isinstance(member, dict) or int(member.get("access_level") or 0) < MIN_ACCESS:
            raise Unsafe("the token's user does not have the Planner role or higher on this project, so it might not "
                         "see every confidential issue; nothing was created")
        return me["id"]

    def listing(self, query):
        out = []
        # Until an EMPTY page, not a short one: the server may cap per_page lower.
        for page in range(1, MAX_PAGES + 2):
            _, rows = self.call("GET", "%s/issues?%s&scope=all&state=all&order_by=created_at&sort=asc&per_page=100&page=%d"
                                % (self.base, query, page))
            if not isinstance(rows, list):
                raise Unresolved("the tracker's issue list is not a list")
            if not rows:
                return out
            out += rows
        raise Unresolved("the tracker holds more than %d pages of scan issues, so the list is incomplete" % MAX_PAGES)

    def managed(self, user_id, authors):
        """Our issues, open and closed, from their markers."""
        rows = [r for r in self.listing("author_id=%d" % user_id) if (r.get("author") or {}).get("id") == user_id]
        for name in authors:
            rows += [r for r in self.listing("author_username=" + quoted(name))
                     if (r.get("author") or {}).get("username") == name]
        out = {}
        for r in rows:
            m = MARKER_RE.search(r.get("description") or "")
            if m:
                out[r["iid"]] = {"iid": r["iid"], "open": r.get("state") == "opened", "body": r["description"],
                                 "confidential": r.get("confidential") is True, "line": m.group(1), "pkg": m.group(2),
                                 "ids": set(m.group(3).split(",")), "digest": m.group(4)}
        return list(out.values())

    def create(self, title, body, labels):
        _, r = self.call("POST", self.base + "/issues",
                         {"title": title, "description": body, "confidential": True, "labels": labels}, ok=(201,))
        if isinstance(r, dict) and r.get("confidential") is True:
            return
        iid = r.get("iid") if isinstance(r, dict) else None
        if not isinstance(iid, int):
            raise Unsafe("the tracker did not confirm that a new issue is confidential; check the newest issues now")
        # Not expected; if the flag is dropped anyway, take the issue down at once.
        url = "%s/issues/%d" % (self.base, iid)
        for method, data, done in (("DELETE", None, "it was deleted"),
                                   ("PUT", {"confidential": True}, "it was made confidential afterwards")):
            with contextlib.suppress(Unresolved):
                _, got = self.call(method, url, data, ok=(200, 202, 204))
                if method == "DELETE" or (isinstance(got, dict) and got.get("confidential") is True):
                    raise Unsafe("the tracker created an issue that is not confidential; %s, and nothing more was "
                                 "filed" % done)
        raise Unsafe("the tracker created issue #%d as PUBLIC and it could not be taken down: delete it now" % iid)

    def update(self, iid, data):
        _, r = self.call("PUT", "%s/issues/%d" % (self.base, iid), data)
        if not isinstance(r, dict) or r.get("confidential") is not True:
            raise Unsafe("issue #%d is not confidential after an update" % iid)


# --- The run ------------------------------------------------------------------------

class Line:
    def __init__(self, name):
        self.name, self.ref, self.images, self.lockfiles = name, None, [], []
        self.findings, self.problems, self.notes, self.empty = [], [], {}, 0

    @property
    def ok(self):
        return not self.problems

    def note(self, what, signs):
        """Count log warnings that do not make the line incomplete. The second scan of a line
        meets the same files, so its count replaces the first unless it is lower."""
        if signs:
            self.notes[what] = max(len(signs), self.notes.get(what, 0))

    def incomplete(self, problem, signs=None):
        """Record a clear failure, once: the second scan of a line meets the same files.
        With `signs`, only if there are any; `problem` then holds a %d for their number."""
        if signs is not None:
            problem = problem % len(signs) if signs else ""
        if problem and problem not in self.problems:
            self.problems.append(problem)


def scan_line(cfg, line, tree, default_tree, scratch):
    found = []
    # Read before scan_lockfiles, which swaps files in `tree`; the paths stay valid.
    ignores = ignorefiles(cfg, [tree, default_tree])
    if line.lockfiles:
        try:
            found += scan_lockfiles(tree, default_tree, scratch, cfg.threshold, line)
        except Unresolved as e:
            line.problems.append("lockfiles: %s" % e)
    for image in line.images:
        for platform in cfg.platforms:
            try:
                found += scan_image(image, platform, ignores, scratch, cfg.threshold, line)
            except Unresolved as e:
                line.problems.append(str(e) if image in str(e) else "image %s (%s): %s" % (image, platform, e))
    line.findings = merge(found)


def scan_all(cfg, scratch, list_only=False):
    """Every line, the default branch first. Raises only for a configuration error."""
    lines = []
    for name, spec in [(DEFAULT, None)] + list(cfg.lines.items()):
        line = Line(name)
        lines.append(line)
        try:
            line.ref = resolve(spec) if spec else Ref("HEAD", git("rev-parse", "HEAD").strip(), False)
            line.images, line.lockfiles = line_images(cfg, name, line.ref), cfg.lockfiles
        except Unresolved as e:
            line.problems.append(str(e))
    default_tree = os.path.join(scratch, "tree-" + DEFAULT)
    for line in lines:
        if list_only and line.ok:
            say("line %s: %s (%s), images: %s" % (line.name, line.ref.name, line.ref.sha[:12],
                                                  " ".join(line.images) or "none"))
        elif line.ok:
            tree = os.path.join(scratch, "tree-" + line.name)
            try:
                dropped = export_tree(line.ref, tree, scratch)
                if dropped:
                    say("NOTE: line %s: %d link(s) that lead out of the tree or nowhere were dropped, so nothing behind "
                        "them was scanned" % (line.name, dropped))
                absent = [n for n in cfg.ignorefiles if not os.path.isfile(os.path.join(tree, n))]
                if line.name == DEFAULT and absent:
                    raise ConfigError("CVE_SCAN_TRIVYIGNORE: %s is not on the default branch" % absent[0])
                scan_line(cfg, line, tree, default_tree, scratch)
            except Unresolved as e:
                line.problems.append(str(e))
            except OSError as e:
                line.problems.append("its files could not be read (%s)" % type(e).__name__)
        if line.empty:
            say("NOTE: line %s: osv-scanner found no package in %d file(s) it read; look at them if they should hold any"
                % (line.name, line.empty))
        for what, n in line.notes.items():
            say("NOTE: line %s: %s logged %d warning(s) about package files or entries it could not read, look up or "
                "compare. What they name may not have been checked; this does not fail the run. Run the scanner itself "
                "(trivy with --debug) to see them" % (line.name, what, n))
        for p in line.problems:
            say("UNRESOLVED line %s: %s" % (line.name, p))
        if line.ref and not list_only:
            at = [f for f in line.findings if f["fail"]]
            found = ""
            if SHOW_COUNTS:
                found = "; %d finding(s) at or above %s or unscored, %d below%s" % (
                    len(at), cfg.threshold, len(line.findings) - len(at),
                    ", %d left out because no fix is published" % sum(map(unfixed, at)) if cfg.ignore_unfixed else "")
            say("line %s: scanned %s%s%s%s" % (
                line.name, "the default branch" if line.name == DEFAULT else line.ref.name,
                "" if line.images else " (no image configured)", found, "" if line.ok else "; INCOMPLETE"))
    return lines


def file_issues(cfg, tracker, user_id, lines):
    """Create, update or leave each finding's issue. Returns False when some were left out."""
    ours = tracker.managed(user_id, cfg.authors)
    default, claimed, new, public = lines[0], set(), [], []
    count = collections.Counter()
    for line in lines:
        for f in line.findings:
            if not f["fail"] or (cfg.ignore_unfixed and unfixed(f)):
                continue
            name, pkg, ids = marker_key(line.name, f)
            match = sorted((i for i in ours if i["line"] == name and i["pkg"] == pkg and i["ids"] & ids
                            and i["iid"] not in claimed), key=lambda i: (not i["open"], -len(i["ids"] & ids), i["iid"]))
            title, block, digest = render(line, f, default)
            if not match:
                new.append((severity_key(f), title, block))
                continue
            issue = match[0]
            claimed.add(issue["iid"])
            reopen = not issue["open"] and {i.upper() for i in f["ids"]} & cfg.reopen
            if not issue["open"] and not reopen:
                count["closed"] += 1
            elif not issue["confidential"]:
                public.append(issue["iid"])
            # An incomplete scan knows less than the issue may already say: leave it alone.
            elif reopen or (issue["digest"] != digest and line.ok and default.ok):
                body, replaced = BLOCK_RE.subn(lambda m: block, issue["body"], count=1)
                if not replaced:  # the end marker was edited away: keep the old text below ours
                    body = block + "\n\nEarlier text:\n\n" + MARKER_RE.sub("", issue["body"])
                data = {"description": body}
                if reopen:
                    data["state_event"] = "reopen"
                tracker.update(issue["iid"], data)
                count["reopened" if reopen else "updated"] += 1
            else:
                count["unchanged"] += 1
    new.sort(key=lambda n: n[0], reverse=True)
    for _, title, block in new[:cfg.max_new]:
        tracker.create(title, block, cfg.labels)
        count["created"] += 1
    scanned = {quoted(x.name) for x in lines if x.ok}
    gone = sum(1 for i in ours if i["open"] and i["line"] in scanned and i["iid"] not in claimed)
    # A package in a file that was only partly read looks the same as a package that is gone.
    advice = "close them by hand"
    if any(x.notes for x in lines if x.ok):
        advice = "WARNING: a file was only partly read; check that the package is really gone before closing one"
    if SHOW_COUNTS:
        say("issues: %d created, %d updated, %d reopened, %d unchanged; %d finding(s) not filed because their issue was "
            "closed; %d open issue(s) no longer match a finding (%s)"
            % (count["created"], count["updated"], count["reopened"], count["unchanged"], count["closed"], gone, advice))
    else:  # printed whether or not there are any, so that the log does not say
        say("issues: filing done; for any open issue that no longer matches a finding, %s" % advice)
    if count["closed"] or not SHOW_COUNTS:
        say("NOTE: a closed issue, including one an MR closed with `Closes #N`, holds its advisory back for good, even "
            "if the problem returns; reopen it or name the advisory in CVE_SCAN_REOPEN")
    for iid in public:
        say("FAIL: issue #%d is not confidential, so it was not updated; make it confidential or close it" % iid)
    if len(new) > cfg.max_new:
        left = ("%d finding(s) have no issue: this run reached CVE_SCAN_MAX_NEW_ISSUES=%d"
                % (len(new) - cfg.max_new, cfg.max_new) if SHOW_COUNTS
                else "not every finding has an issue: this run reached CVE_SCAN_MAX_NEW_ISSUES")
        say("FAIL: %s. The next run files more" % left)
    return not public and len(new) <= cfg.max_new


def run(mode, env, transport=urllib_transport, sleep=time.sleep):
    global SHOW_COUNTS
    SHOW_COUNTS = not env.get("CI")
    try:
        cfg = load_config(env, need_token=not mode)
        branch, main_branch = env.get("CI_COMMIT_BRANCH"), env.get("CI_DEFAULT_BRANCH")
        if main_branch and branch != main_branch:
            raise ConfigError("this pipeline runs on %r, not the default branch %r: point the schedule at the default "
                              "branch" % (branch or "no branch", main_branch))
        needed = ["git", "jq"] + ["osv-scanner"] * bool(cfg.lockfiles) + ["trivy"] * any(cfg.images.values())
        absent = [t for t in needed if not shutil.which(t)] if mode != "--list" else []
        if absent:
            raise Unresolved("not installed: " + ", ".join(absent))
        tracker = user_id = None
        if not mode:
            api, why = forge_http.checked_api(env, JOB)
            if why or not env.get("CI_PROJECT_ID"):
                raise ConfigError("the token is not sent: " + (why or "CI_PROJECT_ID is not set"))
            tracker = Tracker(api, env["CI_PROJECT_ID"], cfg.token, transport, sleep)
            user_id = tracker.check_access()
        with tempfile.TemporaryDirectory(prefix="cve-scan-") as scratch:
            lines = scan_all(cfg, scratch, list_only=mode == "--list")
        filed = file_issues(cfg, tracker, user_id, lines) if tracker else True
        incomplete = [x.name for x in lines if not x.ok]
        if incomplete:
            raise Unresolved("%d of %d line(s) were not fully scanned: %s"
                             % (len(incomplete), len(lines), ", ".join(incomplete)))
        if not filed:
            return 1
        say({"--list": "listed only; nothing was scanned", "--dry-run": "DRY RUN: scanned, and nothing was filed"}
            .get(mode, "OK: %d line(s) scanned; every finding at or above the threshold has an issue" % len(lines)))
        return 0
    except ConfigError as e:
        say("CONFIG ERROR: %s" % e)
        return 3
    except Unsafe as e:
        say("FAIL: %s" % e)
        return 1
    except Unresolved as e:
        say("UNRESOLVED: %s" % e)
        return 2


def main(argv):
    if argv == ["--self-test"]:
        import cve_scan_selftest
        return cve_scan_selftest.main(sys.modules[__name__])
    if argv not in ([], ["--dry-run"], ["--list"]):
        print("usage: check-release-cves.py [--dry-run | --list | --self-test]", file=sys.stderr)
        return 3
    try:
        return run(argv[0] if argv else "", os.environ)
    except Exception as e:  # noqa: BLE001 - a traceback in a public log could quote a finding
        if not os.environ.get("CI"):
            raise
        say("UNRESOLVED: internal error (%s); run it locally with --dry-run for the details" % type(e).__name__)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
