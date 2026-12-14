"""The opaque host id the cost ledger's commit trailers and sweep records name (#3152, ported from macrodream/blueprint#500).

Why opaque: Visiban is a public repo, so a `Claude-Host:` trailer that carried a
hostname would publish machine names. The id is 8 random hex characters from `secrets`, made once and
kept at `${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-host-id` (mode 0600). It is never derived from the
hostname, the user name or any other machine property: nothing about the machine can be read back
from it. `scripts/cost-ledger host-id` prints it, so an owner can tell which of their machines is which.
"""
import os
import re
import secrets
import tempfile

HOST_RE = re.compile(r"^[0-9a-f]{8}\Z")
FILE = "mr-cost-host-id"


def config_root():
    return os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")


def host_path(root=None):
    return os.path.join(root or config_root(), FILE)


def read_host_id(root=None):
    """The stored id, or None when there is none or it is not 8 lowercase hex characters."""
    try:
        with open(host_path(root), encoding="ascii") as f:
            v = f.read(64).strip()
    except (OSError, UnicodeDecodeError):
        return None
    return v if HOST_RE.match(v) else None


def host_id(root=None):
    """The machine's id, made on first use. The new id is written to a temp file and published with
    os.link, which fails when the file already exists, so the file never holds a partial value and two
    first uses at once agree on one id (the loser reads the winner's). A stored value that does not
    validate (a hostname someone typed, say) is replaced. None only when the config dir cannot be written."""
    v = read_host_id(root)
    if v:
        return v
    path = host_path(root)
    d = os.path.dirname(path)
    try:
        os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".host-id-", dir=d)
    except OSError:
        return None
    try:
        with os.fdopen(fd, "w", encoding="ascii") as f:
            f.write(secrets.token_hex(4) + "\n")
        os.chmod(tmp, 0o600)
        for _attempt in range(2):
            try:
                os.link(tmp, path)
                break
            except FileExistsError:
                if read_host_id(root):
                    break
                try:
                    os.remove(path)  # complete but invalid (never partial: it was published by link)
                except OSError:
                    pass
    except OSError:
        return None
    finally:
        try:
            os.remove(tmp)
        except OSError:
            pass
    return read_host_id(root)
