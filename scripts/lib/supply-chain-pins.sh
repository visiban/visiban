#!/usr/bin/env bash
# scripts/lib/supply-chain-pins.sh: the osv-scanner and trivy binaries the cve-scan
# job installs (#3639). Ported from macrodream/blueprint.
#
# The dep-scan-osv job carries the same osv-scanner pin (its image has no bash);
# scripts/tests/cve-scan-module.test.sh fails when the two differ. trivy-scan
# pins its own image by digest and is not covered here. When a pin moves, also go
# over the scanner's log messages again: scripts/check-release-cves.py
# (OSV_FAIL_*, OSV_NOTE, TRIVY_NOTE) reads them to tell a scan that failed from
# one that only skipped an entry.
#
# Bump a pin by changing the version AND both checksums in the same commit. The
# checksums come from the project's published checksum file for that release
# (osv-scanner: osv-scanner_SHA256SUMS; trivy: trivy_<ver>_checksums.txt). A
# download whose sha256 does not match is refused.
#
# Pure definitions plus install helpers; sourcing has no side effects.

OSV_SCANNER_VERSION="v2.3.8"
OSV_SCANNER_SHA256_LINUX_AMD64="bc98e15319ed0d515e3f9235287ba53cdc5535d576d24fd573978ecfe9ab92dc"
OSV_SCANNER_SHA256_LINUX_ARM64="8158b18edd2d03b1a30d905ca91b032bc62262167be8f206c27114f08823e27c"

TRIVY_VERSION="0.77.0"
TRIVY_SHA256_LINUX_AMD64="c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6"
TRIVY_SHA256_LINUX_ARM64="fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595"

# _pin_arch — echo amd64|arm64 for this machine, or return 1.
_pin_arch() {
  case "$(uname -m)" in
    x86_64|amd64)  echo amd64 ;;
    aarch64|arm64) echo arm64 ;;
    *) echo "supply-chain-pins: unsupported architecture $(uname -m)" >&2; return 1 ;;
  esac
}

# _pin_verify_sha256 <file> <expected> — return 0 only on an exact match.
_pin_verify_sha256() {
  local actual
  if command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$1")"; else actual="$(shasum -a 256 "$1")"; fi
  actual="${actual%% *}"
  if [ "$actual" != "$2" ]; then
    echo "supply-chain-pins: checksum mismatch for $1 (got $actual, want $2)" >&2
    return 1
  fi
}

# install_osv_scanner <dest-dir> — download the pinned osv-scanner into <dest-dir>/osv-scanner.
install_osv_scanner() {
  local dest="$1" arch want tmp
  arch="$(_pin_arch)" || return 1
  if [ "$arch" = amd64 ]; then want="$OSV_SCANNER_SHA256_LINUX_AMD64"; else want="$OSV_SCANNER_SHA256_LINUX_ARM64"; fi
  tmp="$(mktemp)"
  curl --proto '=https' --tlsv1.2 -fsSL --max-time 120 --retry 3 -o "$tmp" \
    "https://github.com/google/osv-scanner/releases/download/${OSV_SCANNER_VERSION}/osv-scanner_linux_${arch}" || { rm -f "$tmp"; return 1; }
  _pin_verify_sha256 "$tmp" "$want" || { rm -f "$tmp"; return 1; }
  install -m 0755 "$tmp" "$dest/osv-scanner" && rm -f "$tmp"
}

# install_trivy <dest-dir> — download the pinned trivy into <dest-dir>/trivy.
install_trivy() {
  local dest="$1" arch want name tmp dir rc=0
  arch="$(_pin_arch)" || return 1
  if [ "$arch" = amd64 ]; then want="$TRIVY_SHA256_LINUX_AMD64" name=64bit; else want="$TRIVY_SHA256_LINUX_ARM64" name=ARM64; fi
  tmp="$(mktemp)"; dir="$(mktemp -d)"
  curl --proto '=https' --tlsv1.2 -fsSL --max-time 180 --retry 3 -o "$tmp" \
    "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-${name}.tar.gz" || { rm -rf "$tmp" "$dir"; return 1; }
  _pin_verify_sha256 "$tmp" "$want" || { rm -rf "$tmp" "$dir"; return 1; }
  { tar -xzf "$tmp" -C "$dir" trivy && install -m 0755 "$dir/trivy" "$dest/trivy"; } || rc=$?
  rm -rf "$tmp" "$dir"
  return "$rc"
}
