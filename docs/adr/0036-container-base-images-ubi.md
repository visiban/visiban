# ADR 0036: Container base images stay on Debian slim and Alpine, not Red Hat UBI

| | |
|---|---|
| **Status** | Accepted 2026-12-27 (owner sign-off, #1548): **no-go** for moving the default images to UBI. No Dockerfile changed. The owner's ruling is recorded as a dated note under this record. |
| **Date** | 2026-12-21 |
| **Issues** | #1548 (related: #1198, #1528, #1074, #1200) |

**The question:** Should the Visiban images move from `python:3.12-slim`, `node:22-alpine` and `nginx:1.30-alpine` to Red Hat Universal Base Image (UBI)?

## What was measured

arm64 images pulled on 2026-12-21 and scanned with Trivy 0.71.1 (`trivy image --scanners vuln`). Size is the on-disk size `docker image ls` reports on a containerd image store. These are **base images only**, not built Visiban images, and the floating tags will give other numbers later. "Fixable" means a critical or high finding that lists a fixed version.

| Image | Size | All findings | Critical | High | Fixable critical and high |
|---|---|---|---|---|---|
| `python:3.12-slim` (Debian 13.8), today's backend | 205 MB | 217 | 0 | 51 | 0 |
| `ubi9/python-312-minimal` | 268 MB | 283 | 0 | 6 | 0 |
| `ubi9/python-312` | 1.53 GB | 9962 | 0 | 315 | 0 |
| `ubi9/ubi-minimal` | 154 MB | 202 | 0 | 5 | 0 |
| `nginx:1.30-alpine`, today's frontend runtime | 102 MB | 19 | 0 | 9 | 9 |
| `ubi9/nginx-124` | 495 MB | 979 | 0 | 9 | 0 |
| `node:22-alpine`, build stage only | 235 MB | 63 | 1 | 37 | 38 |
| `ubi9/nodejs-22-minimal` | 352 MB | 572 | 0 | 49 | 0 |

Read the "fixable" column with care. Zero on a Debian or Red Hat image means the distribution has published no fix for what Trivy found, not that the findings are harmless. Alpine's nine nginx findings had fixes available that day, which a rebuild on a newer base can pick up.

## Not measured

- Size and findings of built Visiban images on UBI, and UBI build time. This needs UBI Dockerfiles, which were not written.
- Whether every locked wheel installs and the test suite passes on UBI. RHEL 9 has an older glibc than Debian 13, and the backend installs binary wheels only.
- amd64.

## Licensing and registry

- Images built only on UBI content can be redistributed, including from a registry of your choosing. Adding non-UBI Red Hat packages removes that right. Content falls under the UBI EULA. UBI follows the RHEL lifecycle, and Red Hat gives no support for it on non-Red Hat platforms ([Red Hat UBI FAQ](https://developers.redhat.com/articles/ubi-faq), questions 20 to 41). The FAQ page does not cover FIPS, and no FIPS property was checked.
- `BASE_REGISTRY` (#1198) is a prefix for Docker Hub library names, and the GitLab dependency proxy serves [Docker Hub only](https://docs.gitlab.com/user/packages/dependency_proxy/). UBI would need its own build argument and pulls from `registry.access.redhat.com` or another mirror.

## Answers to the issue's other questions

- **Which UBI flavor:** minimal language images if UBI is ever built. The full `python-312` image carries a build toolchain.
- **nginx:** `ubi9/nginx-124` is almost five times the Alpine image and an older nginx line than 1.30. Its config layout and user differ from the official image, so the non-root setup in `frontend/Dockerfile.prod` would need rework.
- **libc:** the backend is already on glibc. Only the frontend runtime and build stage use musl.
- **OSS or enterprise:** an extra image variant is a packaging choice that needs an `enterprise-check` if requested.
- **Compatibility:** any variant must keep tags, entrypoints, the UID and GID (1001 for the backend, 101 for the frontend), and the ports (8000 for the backend, 8080 for the frontend). A variant would need new tags, never a change under the existing ones.

## Decision (proposed)

**No-go** for replacing the default images. The measured gain is fewer high findings in the backend base (6 against 51). The costs are a larger backend base, a much larger frontend base, a second registry, and unverified wheel and build behavior.

**Variant, only on demand:** if an adopter needs UBI (OpenShift or RHEL policy), build an additional `-ubi` backend image from `python-312-minimal` and measure the items above first.

**2026-12-27:** the owner accepted this record as written: the container images stay on Debian slim and Alpine, and a `-ubi` variant is built only if an adopter needs one.
