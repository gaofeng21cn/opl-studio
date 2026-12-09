# OPL Link connection

OPL Link is the native mobile, tablet, and Web companion (`https://link.medopl.com`) for One Person Lab App. It
continues the same conversations and pending requests on Studio’s existing
DSH Host and persistent Codex / Antigravity harnesses. It does not start another runtime or
copy conversation history into a separate backend.

The primary product behavior is remote operation of the existing desktop App:
conversation reading and continuation, approvals, questions, and workspace
results. Optional phone connectors are governed by the App-owned
[extension contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-extensions.json).
They default to disabled and do not enter ordinary desktop or ordinary phone
remote conversations. Only an explicit selection for the current request,
intersected with module permission, device capability, live lease, trusted
source and canonical owner admission, may expose selected tools. The next
request does not inherit them.

The current implementation never registers global mobile tools on desktop turns
(Codex's public turn start/steer contract has no verified request-scoped dynamic
tool input, and global registration or prompt keywords would pollute unrelated
conversations). Instead, optional phone capabilities use the explicit one-shot
foreground context path on iOS: when the user explicitly selects a capability
for a message, OPL Link gathers a bounded result on the phone, attaches it to
that single outgoing message, and clears the selection immediately after send.

App owns the [companion wire contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-wire.json)
and [internet connection contract](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-remote-companion-internet.json).
This guide describes their Studio implementation. Source qualification and a
public service deployment are separate acceptance surfaces.

## Connect within OPL App

1. Open **Settings → Libraries & Connections → Remote & web access → OPL Link**.
2. Sign in with your unified **OPL Cloud / OPL Gateway** account. Cross-device access starts automatically unless you turned it off on this device.
3. In OPL Link on iPhone, Android, Tablet, or Web (`https://link.medopl.com`), sign in to the same OPL Cloud account (OIDC PKCE / Passkey or email sign-in). Link connects to eligible online Cloud Workspaces and local computers/tablets automatically.
4. To pause remote access on this device, choose **Turn off remote access** (or manage it from the Android Host top control sheet when embedded inside One Person Lab Android). Existing remote sessions close and the setting persists across restarts.
5. Configure **Remote approval policy** (`approvalMode`: `auto` default or `manual` OPL Link confirmation) from Fleet Bridge, Studio settings, or the Android Host control sheet.

The default connection uses `https://link.medopl.com`. Keep the computer online
and OPL App running.
There is no guarantee of background delivery while iOS suspends Link or the
computer sleeps.

To connect with a QR code, wait for **Phone access is ready**, then choose
**Create pairing code**. Scan it in OPL Link and verify the computer fingerprint
shown on both devices.

The desktop code is single use and expires after two minutes. Its business
claim code travels only inside the encrypted channel pinned to the desktop
public key. Relay enrollment alone does not authorize conversation access.
A claimed business credential lasts 30 days and is tied to the enrolling phone
identity. If claiming returns an unknown outcome, generate a fresh desktop
code instead of retrying the old claim.

The device list shows names and last connection times. **Disconnect** invalidates
the local business credential and closes its streams before asking Relay to
revoke the phone token. A Relay failure remains an error; the local business
credential stays invalid. A phone disconnect first receives the local
revocation acknowledgement, then revokes its own Relay token via REST. This
keeps the acknowledgement available until the encrypted connection closes.

## Ownership and transport

Desktop carriers delegate OPL Link to the standalone **OPL Fleet Bridge** (`@one-person-lab/opl-link-host`), while headless Cloud and Android carriers embed the exact same `@one-person-lab/opl-link-host` companion core and `MultiHarnessRouter` in-process via `vendor/opl-link-host/embedded.mjs`.

Both desktop and embedded carriers expose Codex and Antigravity/Gemini harnesses, `streamingDrafts` (`?partial=1`), `resumableEvents` (`afterSeq` / `Last-Event-ID`), `forkThread`, and `e2eePush`, backed by `ConnectionController`, `HostServerConnection`, `HostServerApi`, `IdentityStore`, `ServerCredentialStore` and `RpcRouter` from [ds-harness-remote](https://github.com/liguobao/ds-harness-remote) at `f214c5abb39434d0e8358956bfca8d4529981fee` (MIT). The only enabled business RPC is upstream `loopback.call`, carrying `http.open`, `http.read` and `close`.

A per-peer in-process adapter supplies the fixed virtual target
`http://127.0.0.1:43177`. It does not bind a socket. It accepts only phone
`/api/link/*` routes, rejects desktop management and generic WebUI APIs, and
never accepts an arbitrary origin or port. Its secure request context comes
from the official authenticated Noise connection, not HTTP forwarded headers.
Other Remote domains, terminals and generic loopback forwarding are not
instantiated or advertised. The existing official RTC carrier negotiates LAN/P2P,
then configured TURN, with the existing WSS Relay as the final fallback. Server
capability negotiation controls whether TURN is available; Studio does not
hardcode a TURN service or require a separate user networking app.

The official carrier owns Noise IK, framing, fragmentation, reconnect and
peer-key verification. Studio uses the unchanged upstream `loadNodeRtcFactory`:
native libwebrtc (`@roamhq/wrtc` `0.10.0`, the fixed upstream optional dependency)
is preferred when available, and the generated RTC bundle
includes werift `0.27.0` as a pure-JavaScript fallback. The runtime bundle can
load, create a peer, read statistics and close without external node_modules,
a native postinstall, or an Electron ABI rebuild. The generator imports the
upstream RTC source closure without modifying its implementation body.

The Host obtains ICE configuration through upstream’s authenticated
`GET /api/v1/turn/credentials?connection_id=...`; short-lived TURN credentials
remain inside the RTC implementation. LAN/P2P/TURN evidence comes from the
actual succeeded selected/nominated candidate pair using upstream
`inspectSelectedPath`, with only candidate types and bounded byte counters
projected. DataChannel counts record SDK send acceptance and received encrypted-frame callbacks;
WSS Relay counts record Relay ciphertext-frame acceptance and receipt. Completed
RPC and file checks establish end-to-end delivery. No IP address, SDP,
credential, candidate ID or business payload is emitted as evidence. An
advertised preference alone cannot establish a direct connection.

If RTC negotiation fails, the companion uses a fresh control connection and
Noise session for its next configured attempt, eventually selecting WSS Relay.
The same Link request journal continues to reject unknown mutation replay. Each new connection receives fresh stream handles;
replacing a connection closes the old handles. Host and data WebSockets and
REST calls attach `X-OPL-Account`; device tokens remain the authorization.

Framework authorizes the Host with the desktop’s existing Gateway account via
the connected `opld` bridge RPC (`connect.gateway.status` and
`connect.gateway.authorizeCompanion`, backed by Framework's Gateway companion
authorization handler):

```text
gatewayClient.call("connect.gateway.authorizeCompanion", { request, credential_file })
```

Studio sends the strict Host descriptor over the connected bridge (with
`opl connect gateway authorize-companion --request-stdin --credential-file <new-private-file> --json`
as the CLI equivalent). Framework writes the credential envelope into a new
mode-0600 file inside a caller-owned mode-0700 temporary directory. Studio
verifies origin and exact local identity, imports the token pair into the
upstream store and removes the temporary directory.
Tokens, Gateway passwords and model keys never reach the renderer. The
persistent public scope and identity binding live in `link-host.json` beside
the upstream identity and credential store under `.opl-studio/link-remote/`.
On restart, the adapter first verifies the existing identity against that
binding, then initializes the official identity store with the saved name and
restores its trusted-peer pins. It verifies the same device ID and public key
again before starting the carrier; a mismatch requires explicit repair.
Identity or account replacement fails explicitly rather than silently pairing
a different computer.

## Conversations, files and recovery

The phone can list/read conversations, start or steer a turn, interrupt,
rename/archive, answer pending questions and approvals, select models, browse
the canonical workspace and download results. Existing thread permissions
stay with Codex. Approval replies offer the canonical request’s allow-once or
deny choices; broader grants stay on the desktop.

Attachment receipts are scoped to the phone and exact canonical thread, or
the desktop’s current workspace for a new conversation. Uploads use 512 KiB
chunks, at most five files of 10 MiB each and a ten-minute receipt TTL. Repeating
the same offset and bytes is idempotent; changed bytes or offsets conflict.
SHA-256 is checked before a receipt becomes ready. Invocation sends only an
`uploadId`; Studio streams those bytes through its existing staged-input owner.
The phone never submits a server filesystem path. Confirmed sends may delete
the temporary upload receipt; uncertain sends retain their canonical outcome
handling and are not replayed.

Downloads retain the canonical workspace’s 256 MiB limit and realpath,
symlink and open-descriptor checks. Each GET range returns up to 512 KiB.
`ETag` identifies the opened file version; later ranges require `If-Match`.
A change returns 412 and the phone discards its partial download.

The authenticated Link SSE source is carried by bounded upstream HTTP reads
of at most 64 KiB, with a 15-second heartbeat, 20-second read idle limit and
64 MiB total stream limit. Backpressure or overflow closes the stream. On EOF,
network loss or reconnect the phone reads canonical state before reopening;
it does not silently discard events. Business mutations reserve a durable
request ID before dispatch. Recovered or uncertain results require owner
readback, with no automatic turn, approval or interrupt replay and no offline
mutation queue.

## Verification and upstream updates

```sh
node scripts/verify-link-remote.mjs
node scripts/build-dsh-plugins.mjs
node --test src/host/link-companion.test.mjs src/host/link-internet.test.mjs src/host/thread-workspace-service.test.mjs
npm run typecheck
node scripts/acceptance/link-companion.mjs
```

Set `OPL_LINK_FRAMEWORK_SOURCE=/path/to/one-person-lab` for the focused tests
to additionally spawn the matching real Framework CLI with an isolated signed-out
account store. That check verifies stderr reason codes reach the existing OPL
Account entry. Both subprocess output streams are bounded and their raw error
bodies remain outside the renderer.

The browser acceptance mounts the actual Settings component, production Web
bridge and real DSH Host with a transport fixture. It checks the address-free
flow, QR, fingerprint, claimed device, revocation and narrow layout. It does
not establish public Relay reachability or native iOS qualification; those
require their corresponding live transport and native-client checks.

`vendor/dsh-remote/provenance.json` records the exact upstream paths,
revision and local SHA-256 values. To refresh from a reviewed checkout at the
contract’s pinned revision, run `node scripts/verify-link-remote.mjs --source /path/to/ds-harness-remote`. The script checks the Git revision, imports the
unchanged Host bundle and protocol schema, and rebuilds only the schema module.
An upstream revision change first belongs to the App contract.

## Advanced direct transport

The existing trusted-HTTPS `/api/link/*` adapter remains available to explicitly
configured integrations. A trusted reverse proxy must overwrite forwarded
headers and disable SSE buffering. `OPL_LINK_TRUST_PROXY=1` enables that trust
only for its listener; existing WebUI authentication still protects desktop
management. The direct pairing API accepts an explicit `endpoint`. It is not
the default Settings flow and does not alter the managed Relay origin.
