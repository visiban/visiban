#!/usr/bin/env python3
"""Scan release images for known vulnerabilities, for `/patch` (#3640).

    patch-image-scan.py <published image>                    what the released image has
    patch-image-scan.py <published image> <rebuilt image>    cleared, remaining and new
    patch-image-scan.py --self-test

The published image is read from its registry, and the rebuilt one from the local Docker
daemon, so a stale local copy of a released tag is never what gets compared.

Exit codes: 0, the last image has no finding with a fixed version. 3, it has some: that is
work for the patch. 1, a scan failed or saw no operating system packages. Nothing is
reported then, because a scan that did not run is not a clean one.

The vulnerability database is downloaded once, first, and the scans run one after the
other: parallel ones collide on the lock of trivy's cache.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile

RANK = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3, "UNKNOWN": 4}


class Stop(Exception):
    """A scan did not produce a result that can be trusted."""


def trivy(*args: str) -> None:
    # An operator's TRIVY_SEVERITY or TRIVY_IGNORE_UNFIXED would silently hide findings.
    keep = ("TRIVY_CACHE_DIR", "TRIVY_DB_REPOSITORY", "TRIVY_USERNAME", "TRIVY_PASSWORD")
    env = {k: v for k, v in os.environ.items() if not k.startswith("TRIVY_") or k in keep}
    # An empty working directory: trivy reads trivy.yaml and .trivyignore from the current one.
    with tempfile.TemporaryDirectory() as empty:
        try:
            r = subprocess.run(["trivy", *args], env=env, cwd=empty, capture_output=True, text=True, errors="replace")
        except OSError as exc:
            raise Stop(f"trivy could not run: {exc}") from None
    if r.returncode:
        raise Stop(f"`trivy {' '.join(args[:2])}` failed ({r.returncode}): {(r.stderr or r.stdout).strip()[-600:]}")


def scan(image: str, source: str) -> dict:
    with tempfile.TemporaryDirectory() as out:
        path = os.path.join(out, "scan.json")
        trivy("image", "--quiet", "--skip-db-update", "--image-src", source, "--scanners", "vuln", "--format", "json",
              "--output", path, image)
        with open(path) as f:
            return read(image, f.read())


def read(image: str, text: str) -> dict:
    """The operating system and the findings of one trivy report."""
    try:
        report = json.loads(text)
        system = report["Metadata"]["OS"]
        results = report["Results"]
        if not any(r.get("Class") == "os-pkgs" for r in results):
            raise KeyError("os-pkgs")
        found: dict[tuple[str, str], dict] = {}
        for result in results:
            for v in result.get("Vulnerabilities") or []:
                key = (v["VulnerabilityID"], v["PkgName"])
                one = found.setdefault(key, {"severity": v.get("Severity", "UNKNOWN"), "installed": set(), "fixed": set()})
                one["installed"].add(v.get("InstalledVersion", ""))
                if v.get("FixedVersion"):
                    one["fixed"].add(v["FixedVersion"])
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise Stop(f"the scan of {image} reports no operating system packages, so it says nothing ({exc!r})") from None
    return {"image": image, "os": f"{system.get('Family')} {system.get('Name')}", "ended": bool(system.get("EOSL")),
            "found": found}


def lines(found: dict, keys) -> list[str]:
    order = sorted(keys, key=lambda k: (not found[k]["fixed"], RANK.get(found[k]["severity"], 4), k))
    return [f"  {found[k]['severity']:<8} {k[0]} {k[1]} {', '.join(sorted(found[k]['installed']))}"
            + (f" -> {', '.join(sorted(found[k]['fixed']))}" if found[k]["fixed"] else " (no fix)") for k in order]


def compare(old: dict, new: dict | None) -> tuple[str, int]:
    """The report, and how many findings of the last image have a fixed version."""
    last = new or old
    out = [f"{i['image']}: {i['os']}{', END OF LIFE' if i['ended'] else ''}, {len(i['found'])} finding(s)"
           for i in (old, new) if i]
    if last["ended"]:
        out.append(f"{last['os']} gets no more security fixes, so findings may be missing here. Ask the user about a newer base image.")
    before, after = old["found"], last["found"]
    if new:
        groups = [("cleared", before, before.keys() - after.keys()), ("remaining", after, before.keys() & after.keys()),
                  ("new", after, after.keys() - before.keys())]
    else:
        groups = [("found", after, after.keys())]
    for name, found, keys in groups:
        out += [f"{name} ({len(keys)})", *lines(found, keys)]
    work = sum(bool(v["fixed"]) for v in after.values())
    if work:
        out.append(f"WORK TO DO: {work} finding(s) in {last['image']} have a fixed version.")
    return "\n".join(out), work


def _self_test() -> int:
    failures = 0

    def check(what: str, good: bool) -> None:
        nonlocal failures
        print(f"SELF-TEST {'OK' if good else 'FAILED'}: {what}")
        failures += not good

    def report(*vulns: tuple, ended: bool = False, kind: str = "os-pkgs") -> str:
        rows = [{"VulnerabilityID": i, "PkgName": p, "InstalledVersion": "1", "FixedVersion": f, "Severity": s} for i, p, f, s in vulns]
        return json.dumps({"Metadata": {"OS": {"Family": "alpine", "Name": "3.1", "EOSL": ended}},
                           "Results": [{"Class": kind, "Vulnerabilities": rows}]})

    def stops(call) -> bool:
        try:
            call()
        except Stop:
            return True
        return False

    a, b, c = ("CVE-1", "busybox", "2", "LOW"), ("CVE-2", "zlib", "", "HIGH"), ("CVE-3", "curl", "3", "CRITICAL")
    text, work = compare(read("old", report(a, b)), read("new", report(b, c)))
    check("findings are cleared, remaining or new", "cleared (1)\n  LOW      CVE-1 busybox 1 -> 2\nremaining (1)\n"
          "  HIGH     CVE-2 zlib 1 (no fix)\nnew (1)\n  CRITICAL CVE-3 curl 1 -> 3" in text)
    check("a fixable finding in the rebuilt image is work", work == 1 and "WORK TO DO: 1 finding(s) in new" in text)
    check("a cleared one and one without a fix are not", compare(read("old", report(a, b)), read("new", report(b)))[1] == 0)
    check("one image alone is listed", compare(read("old", report(a, b)), None)[1] == 1)
    check("an ended operating system is flagged", "Ask the user" in compare(read("o", report()), read("n", report(ended=True)))[0]
          and "Ask the user" not in compare(read("o", report(ended=True)), read("n", report()))[0])
    check("a report without operating system packages is not a clean one", all(stops(lambda t=t: read("x", t)) for t in (
        "", "{}", "[]", '{"Metadata": {"OS": {}}, "Results": null}', '{"Metadata": {}, "Results": []}', report(kind="lang-pkgs"))))
    with tempfile.TemporaryDirectory() as tmp:
        fake, path, env = os.path.join(tmp, "trivy"), os.environ.get("PATH", ""), dict(os.environ)
        with open(fake, "w") as f:
            f.write(f"#!/bin/sh\necho \"$TRIVY_SEVERITY$*\" >> {tmp}/calls\n[ ! -e {tmp}/fail ] || exit 1\n"
                    f"while [ $# -gt 0 ]; do [ \"$1\" != --output ] || cp {tmp}/report \"$2\"; shift; done\n")
        os.chmod(fake, 0o755)
        with open(os.path.join(tmp, "report"), "w") as f:
            f.write(report(a))
        os.environ.update(PATH=f"{tmp}:{path}", TRIVY_SEVERITY="CRITICAL")
        try:
            check("a fixable finding exits 3", main(["old", "new"]) == 3)
            with open(os.path.join(tmp, "calls")) as f:
                calls = f.read().splitlines()
            check("the database comes first, once, and settings that hide findings are dropped",
                  calls[0] == "image --download-db-only --quiet" and len(calls) == 3
                  and all(c.startswith("image --quiet --skip-db-update") for c in calls[1:]))
            check("the published image comes from its registry, the rebuilt one from Docker",
                  "--image-src remote " in calls[1] and "--image-src docker " in calls[2])
            open(os.path.join(tmp, "fail"), "w").close()
            check("a scan that fails exits 1", main(["old"]) == 1)
            os.environ["PATH"] = os.path.join(tmp, "none")
            check("and so does a missing trivy", main(["old"]) == 1)
        finally:
            os.environ.clear()
            os.environ.update(env)
    print("patch-image-scan: self-test " + ("FAILED" if failures else "passed."))
    return 1 if failures else 0


def main(argv: list[str]) -> int:
    if argv == ["--self-test"]:
        return _self_test()
    if len(argv) not in (1, 2) or any(a.startswith("-") for a in argv):
        print(__doc__, file=sys.stderr)
        return 2
    try:
        trivy("image", "--download-db-only", "--quiet")
        old = scan(argv[0], "remote")
        text, work = compare(old, scan(argv[1], "docker") if argv[1:] else None)
    except Stop as exc:
        print(f"Error: {exc}. This image was NOT scanned.", file=sys.stderr)
        return 1
    print(text)
    return 3 if work else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
