# OCI Preview Distribution

The OCI carrier packages the same React renderer and Node host core used by the
desktop and standalone WebUI carriers, running without Electron. This reference covers the independently versioned Studio OCI Preview
and its Cloud handoff. The App's Studio-based Docker Stable line is separately
owned by the [App distribution reference](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/docs/delivery/distribution-and-install-ssot.md).
Preview publication does not qualify that line or prove Cloud activation.

## Android Local Node Runtime Input

OPL Link Android consumes the Linux/ARM64 Studio root filesystem for its
optional local Codex node. The App owns the Android product contract, the
Android repository owns the installer, and this repository owns the runtime
image input. An image is exported with `docker export` and `gzip` because the
Android host supplies its own PRoot process and mounts app-private `/data` and
`/projects` paths. The output contains no image daemon or Docker data volume.

Build from a tracked-clean Studio commit with an available native ARM64
BuildKit builder. The existing dependency resolver chooses the currently
qualified Framework inputs, App product profile, and exact Linux/ARM64 Codex
package before the image is built.

```bash
npm run build:android-runtime -- \
  --output /tmp/opl-studio-android-linux-arm64.tar.gz \
  --manifest /tmp/opl-studio-android-linux-arm64.tar.gz.json
```

The adjacent `opl_studio_android_runtime.v1` manifest records the SHA-256 and
byte length of the exact compressed artifact, Studio/App/Framework source
commits, resolved Codex version, and the in-rootfs entrypoint. Installers
verify that manifest before unpacking to a new private runtime directory.
Normal Debian filesystem symlinks such as `/bin -> usr/bin` target the guest
root. Installer archive handling must preserve root-relative semantics and
never follow an entry through the Android host filesystem.

The publisher signs the exact UTF-8 manifest bytes, including the final LF,
with an OpenSSH Ed25519 SSHSIG detached signature:

```bash
ssh-keygen -Y sign \
  -f "$OPL_ANDROID_RUNTIME_SIGNING_KEY" \
  -n opl-studio-android-runtime-v1 \
  -O hashalg=sha512 \
  /tmp/opl-studio-android-0.1.19-linux-arm64.tar.gz.json
```

OpenSSH writes the adjacent `.sig` file. Android pins the signing public key
`ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJmVHoVORamPHEt9wkflSyh5aY9N3SAvbQ1vPdjrMU8/`
with fingerprint `SHA256:HqS+CoAU7Hv+cNmevMXfWoUHc86sg7hkycH0UO9JZ5M` and
verifies the SSHSIG namespace, key, signature, and manifest bytes before
checking the artifact SHA-256 and length. The signature authenticates the
manifest; its SHA-256 binds the compressed rootfs.

For a portable verifier fixture, `ssh-keygen -Y verify` accepts the detached
signature when given an allowed-signers entry for identity `gaofeng21cn` and
namespace `opl-studio-android-runtime-v1`.

Each Studio runtime uses a signed Git tag named
`android-runtime-v<studioVersion>` and a matching GitHub Release. The Release
contains the compressed rootfs, adjacent manifest, and `.sig` file. Verify the
annotated tag signature through GitHub's tag verification API and read back all
three immutable asset names and bytes before sharing the download URLs. This
runtime Release is independent of the Studio OCI Preview and desktop release
channels.

The entrypoint listens only on `127.0.0.1`. The Android app creates a random
WebUI password and independent session-signing secret in app-private `/data`
files before launch. WebUI password authentication stays enabled for its
loopback Studio workbench, and the persistent signing secret keeps WebView
sessions stable across service restarts. `/data/codex` holds the independent
headless Codex state, while `/projects` is the only Codex workspace mount.
Android SAF and `DocumentsProvider` remain responsible for external user-file
access.

The publication owner emits an `opl_studio_cloud_workspace_image_handoff.v1`
receipt containing the immutable index, child identities, verification, and
rollback input. Read that receipt and registry readback before installation.
`preview` and `latest` are mutable convenience aliases, never installation or
rollback identity; their names do not imply Stable adoption.

## Host-Managed Lifecycle

The host manager keeps installation state outside the checkout and drives the
fixed `docker-compose.distribution.yaml` template. Registry installs and updates
must use a digest reference:

```bash
node scripts/oci/manage.mjs install \
  --image ghcr.io/OWNER/IMAGE@sha256:DIGEST
node scripts/oci/manage.mjs status
node scripts/oci/manage.mjs start
node scripts/oci/manage.mjs update \
  --image ghcr.io/OWNER/IMAGE@sha256:NEW_DIGEST
node scripts/oci/manage.mjs recreate
node scripts/oci/manage.mjs rollback
node scripts/oci/manage.mjs uninstall
```

`install` and `update` resolve and record the observed Docker image ID. Update
does not advance the state file until the new container is healthy. If startup
fails, the manager recreates the previous image and reports whether recovery
succeeded. `rollback` swaps the current and previous immutable identities.

Uninstall preserves the named `/data` and `/projects` volumes. Destructive data
removal requires the explicit `uninstall --purge-data` form. The operation lock
prevents concurrent host lifecycle writers, the installed Compose template is
checked against its recorded SHA-256 before each Docker mutation, and the state
file is replaced atomically with user-only permissions.

For a locally built candidate, `--allow-local-image` is required. The manager
then stores the image ID, never the mutable tag, and marks the receipt as local
candidate evidence. This option is not a registry release path.

## Security Boundary

The distribution template enforces UID/GID 1000, a read-only root filesystem,
`no-new-privileges`, all Linux capabilities dropped, a bounded PID count, and a
restricted temporary filesystem. Only `/data` and `/projects` are persistent.
The container listens on port `3000`; the distribution Compose template maps it
to `127.0.0.1:${OPL_APP_PORT:-4178}`. Cloud mode requires password auth and
signed sessions through `OPL_WEBUI_DEPLOYMENT_MODE=cloud`,
`OPL_WEBUI_AUTH_MODE=password`, `OPL_WEBUI_PASSWORD_FILE`, and
`OPL_WEBUI_SESSION_SECRET_FILE`. The session secret must contain at least 32
bytes. The signed `opl-studio-session` cookie is HttpOnly, SameSite=Lax, valid for
30 days, and all state-changing requests require a session-bound CSRF token.

The trusted deployment proxy supplies a single `X-Forwarded-Prefix` when it
strips a Workspace path. Studio accepts that header only in Cloud mode or when
`OPL_WEBUI_TRUST_PROXY=1`; the proxy must replace client-supplied values and must
keep the host inaccessible except through that boundary. A validated prefix
sets the renderer's HTML base, API and SSE URLs, downloads, login redirects and
session-cookie Path. A root deployment keeps `/`. Invalid trusted prefixes are
rejected. Renderer requests never derive a Workspace from cookies or rewrite
another Workspace's route. Index injection uses the pinned official DSH renderer
once, preserving its boot rows and readiness signal.

Studio does not terminate public TLS or own Workspace routing and tenant
isolation. Those remain Cloud proxy responsibilities; the manager continues to
bind its local distribution to loopback.

## Multi-Architecture Contract

The source contract targets `linux/amd64` and `linux/arm64` from one Dockerfile.
For the build plan, set `OPL_CODEX_NPM_SPEC` to the exact `@openai/codex@<version>` selected by the App dependency resolver for the chosen Framework and App commits.

```bash
node scripts/oci/build-plan.mjs \
  --image ghcr.io/OWNER/IMAGE:v26.8.15 \
  --source-revision 0123456789abcdef0123456789abcdef01234567 \
  --framework-ref 0123456789abcdef0123456789abcdef01234567 \
  --app-ref 0123456789abcdef0123456789abcdef01234567 \
  --codex-spec "$OPL_CODEX_NPM_SPEC" \
  --output ./out/one-person-lab.oci.tar
```

The plan requests BuildKit provenance, an SBOM, both platforms, and a local OCI
layout. It deliberately does not execute a build or push an image. The Preview
publication workflow uses native GitHub-hosted `amd64` and `arm64` runners,
smokes each exact child digest, combines an immutable index, verifies the SPDX
and SLSA attestations, and signs the index and both children with GitHub OIDC and
Cosign. It moves only the `preview` and `latest` aliases after anonymous native smoke and
emits `opl_studio_cloud_workspace_image_handoff.v1`. Cloud activation and final
Workspace runtime readback remain separate owner gates.

The Dockerfile pins the multi-platform Node base by digest and pins App and
Framework source inputs by Git commit. Codex and Bun are exact package versions,
but their registry artifact integrity is not independently attested by this
repository. OCI labels record the supplied source revision; a label is
provenance metadata, not signature verification.

## Validation

```bash
node --test tests/oci/*.test.mjs tests/headless/docker-contract.test.mjs
npm run smoke:docker:lifecycle
npm run smoke:docker
npm test
docker compose config
docker compose -f docker-compose.distribution.yaml config
git diff --check
```

The lifecycle smoke builds two local images, then proves install, start, update,
recreate, rollback, preserving uninstall, reinstallation, destructive uninstall,
volume persistence, health, image identity, loopback publication, and container
hardening on the current Docker host. The hosted Preview workflow additionally
proves public anonymous exact-digest access, registry identity, native
dual-architecture runtime behavior, and supply-chain identity. It does not prove
Cloud activation or Stable adoption.

## Publication Order

For a joint desktop and OCI release, first commit the matching `package.json`
and lockfile version to canonical Studio `main`, then dispatch
`studio-webui-preview.yml` from `main`. Its source gate accepts numeric
`major.minor.patch` versions and requires the matching Git release tag to be
unused. The workflow freezes `github.sha`, publishes the immutable OCI version
and source tags, and emits the handoff; it does not create a Git tag or GitHub
Release. Wait for the entire OCI workflow to succeed before creating the
desktop release tag at that exact Studio commit. Preserve the handoff alongside
the desktop release evidence. An existing immutable OCI version or source tag
must be reconciled before retrying publication.

The source gate checks out the external commits declared in
`src/candidateContractEvidence.json` and runs Client conformance with
`--pinned-cohort`, checking each declared commit/tree pair and reading contracts
from those exact commits. This keeps qualification and image build inputs equal
when upstream `main` advances. The conformance command without that flag retains
its current-main audit behavior.
