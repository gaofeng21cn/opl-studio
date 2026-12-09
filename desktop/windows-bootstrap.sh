#!/usr/bin/env bash
set -Eeuo pipefail

bootstrap_stage=payload_validation
stage() { bootstrap_stage=$1; printf 'OPL_BOOTSTRAP_STAGE=%s\n' "$bootstrap_stage" >&2; }
trap 'code=$?; printf "OPL_BOOTSTRAP_FAILURE=%s:%s\n" "$bootstrap_stage" "$code" >&2; exit "$code"' ERR
stage payload_validation

payload=${1:?Missing packaged Linux payload}
[[ "$payload" == /mnt/*/opl-wsl-host ]] || { printf 'Invalid OPL bootstrap payload path.\n' >&2; exit 64; }
[[ "$(id -u)" == 0 ]] || { printf 'OPL guest bootstrap requires root.\n' >&2; exit 64; }

payload_mode=""
bootstrap_node=""
if [[ -f "$payload/runtime/node.tar.gz" && -f "$payload/runtime/codex.tar.gz" ]]; then
  payload_mode="v2"
  install -d -m 0755 /opt/opl/studio-runtime
  rm -rf /opt/opl/studio-runtime/node.pending
  mkdir -p /opt/opl/studio-runtime/node.pending
  tar -xzf "$payload/runtime/node.tar.gz" --no-same-owner -C /opt/opl/studio-runtime/node.pending
  bootstrap_node="/opt/opl/studio-runtime/node.pending/bin/node"
elif [[ -x "$payload/runtime/node/bin/node" ]]; then
  payload_mode="v1"
  bootstrap_node="$payload/runtime/node/bin/node"
else
  printf 'Packaged Linux Node is unavailable.\n' >&2
  exit 69
fi
[[ -x "$bootstrap_node" ]] || { printf 'Packaged Linux Node is unavailable.\n' >&2; exit 69; }

legacy_identity=0
if [[ -f /etc/opl/identity.json ]] || [[ -f /etc/opl-studio/identity.json ]]; then legacy_identity=1; fi

export DEBIAN_FRONTEND=noninteractive
if ! "$bootstrap_node" -v >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  stage system_dependencies
  apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update
  apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 install -y --no-install-recommends libatomic1
  stage payload_validation
fi

# The host already verifies the full payload inventory. Recheck the exact
# bootstrap paths before privileged guest installation, without eval or shell text.
if ! mapfile -t binding < <("$bootstrap_node" --input-type=module - "$payload" "$payload_mode" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const root=process.argv[2], mode=process.argv[3], manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
const b=manifest.bootstrap;
const isV2=manifest.schema==='opl_studio_windows_guest_host.v2';
if((mode==='v2'?!isV2:manifest.schema!=='opl_studio_windows_guest_host.v1')
  ||b?.node?.root!=='runtime/node'
  ||b?.codex?.path!=='runtime/codex/vendor/x86_64-unknown-linux-musl/bin/codex'||b?.framework_installer!=='runtime/opl-install.sh'
  ||!/^v?\d+\.\d+\.\d+$/.test(b.node.version)||!/^\d+\.\d+\.\d+$/.test(b.codex.version)
  ||! /^[0-9a-f]{40}$/.test(b.framework_ref)
  ||(isV2&&(b?.node?.archive!=='runtime/node.tar.gz'||b?.codex?.archive!=='runtime/codex.tar.gz'))) throw Error('Invalid bootstrap manifest');
const required = isV2
  ? ['runtime/node.tar.gz','runtime/codex.tar.gz',b.framework_installer,'desktop/windows-guest-inspect.mjs','desktop/windows-framework-install.mjs','packages/host-kit/official-profile.mjs']
  : ['runtime/node/bin/node',b.codex.path,b.framework_installer,'desktop/windows-guest-inspect.mjs','desktop/windows-framework-install.mjs'];
for(const relative of required) {
  const expected=manifest.files.find(item=>item.path===relative)?.sha256;
  if(!expected||crypto.createHash('sha256').update(fs.readFileSync(path.join(root,relative))).digest('hex')!==expected) throw Error(`Bootstrap byte mismatch: ${relative}`);
}
console.log(b.framework_ref);console.log(b.node.version);console.log(b.codex.version);
NODE
); then
  rm -rf /opt/opl/studio-runtime/node.pending
  exit 65
fi
[[ ${#binding[@]} == 3 ]] || { rm -rf /opt/opl/studio-runtime/node.pending; printf 'Incomplete OPL bootstrap binding.\n' >&2; exit 65; }
framework_ref=${binding[0]}

stage system_dependencies
if [[ -f /etc/opl-studio/wsl-base-ready.json ]] \
  && command -v curl >/dev/null \
  && command -v git >/dev/null \
  && command -v ffmpeg >/dev/null \
  && command -v ffprobe >/dev/null \
  && command -v python3 >/dev/null \
  && command -v gh >/dev/null; then
  :
else
  if [[ "$legacy_identity" != 1 ]] || ! command -v gh >/dev/null || ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
    apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update
    apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 install -y --no-install-recommends ca-certificates curl git ffmpeg python3 build-essential unzip libatomic1
  fi
  # Ubuntu's older GitHub CLI requires login even to install a public extension.
  # Keep gh owned by apt and consume GitHub's signed native package source.
  stage github_cli
  if [[ ! -f /etc/apt/sources.list.d/opl-github-cli.list ]] || ! command -v gh >/dev/null; then
    install -d -m 0755 /etc/apt/keyrings
    curl --fail --location --connect-timeout 20 --max-time 120 --retry 3 \
      https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /etc/apt/keyrings/githubcli-archive-keyring.gpg
    chmod 0644 /etc/apt/keyrings/githubcli-archive-keyring.gpg
    printf '%s\n' 'deb [arch=amd64 signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main' \
      > /etc/apt/sources.list.d/opl-github-cli.list
    apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update
    apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 install -y --no-install-recommends gh
  fi
fi
stage guest_user
if ! id opl >/dev/null 2>&1; then useradd --create-home --shell /bin/bash opl; fi
[[ "$(getent passwd opl | cut -d: -f6)" == /home/opl ]] || { printf 'OPL guest user has an unexpected home.\n' >&2; exit 65; }
install -d -m 0755 /opt/opl/studio-runtime /opt/opl/studio-bootstrap /etc/opl-studio
stage runtime_install
if [[ "$payload_mode" == "v2" ]]; then
  # /opt/opl/studio-runtime/node.pending was already extracted from node.tar.gz inside Linux.
  if [[ -e "/opt/opl/studio-runtime/node" ]]; then
    rm -rf "/opt/opl/studio-runtime/node.previous"
    mv "/opt/opl/studio-runtime/node" "/opt/opl/studio-runtime/node.previous"
  fi
  mv "/opt/opl/studio-runtime/node.pending" "/opt/opl/studio-runtime/node"
  rm -rf "/opt/opl/studio-runtime/codex-root.pending"
  mkdir -p "/opt/opl/studio-runtime/codex-root.pending"
  tar -xzf "$payload/runtime/codex.tar.gz" --no-same-owner -C "/opt/opl/studio-runtime/codex-root.pending"
  chmod +x /opt/opl/studio-runtime/node/bin/node /opt/opl/studio-runtime/node/bin/npm /opt/opl/studio-runtime/node/bin/npx || true
  chmod +x /opt/opl/studio-runtime/codex-root.pending/vendor/x86_64-unknown-linux-musl/bin/codex || true
  if [[ -e "/opt/opl/studio-runtime/codex-root" ]]; then
    rm -rf "/opt/opl/studio-runtime/codex-root.previous"
    mv "/opt/opl/studio-runtime/codex-root" "/opt/opl/studio-runtime/codex-root.previous"
  fi
  mv "/opt/opl/studio-runtime/codex-root.pending" "/opt/opl/studio-runtime/codex-root"
else
  for binding in node:node codex:codex-root; do
    source=${binding%%:*}
    target=${binding##*:}
    rm -rf "/opt/opl/studio-runtime/$target.pending"
    cp -a "$payload/runtime/$source" "/opt/opl/studio-runtime/$target.pending"
    if [[ -e "/opt/opl/studio-runtime/$target" ]]; then
      rm -rf "/opt/opl/studio-runtime/$target.previous"
      mv "/opt/opl/studio-runtime/$target" "/opt/opl/studio-runtime/$target.previous"
    fi
    mv "/opt/opl/studio-runtime/$target.pending" "/opt/opl/studio-runtime/$target"
  done
fi
install -m 0644 "$payload/desktop/windows-guest-inspect.mjs" /opt/opl/studio-bootstrap/inspect.mjs
for command in node npm npx; do ln -sfn "/opt/opl/studio-runtime/node/bin/$command" "/usr/local/bin/$command"; done
ln -sfn /opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex /usr/local/bin/codex
install -d -o opl -g opl -m 0700 /home/opl/.codex /home/opl/code
# Persist the first-install intent before Framework creates owner state. Existing
# upgrades retain their receipt and never enter this path.
install -d -m 0700 -o opl -g opl /home/opl/.local /home/opl/.local/state /home/opl/.local/state/opl
chown opl:opl /home/opl/.local /home/opl/.local/state /home/opl/.local/state/opl
stage profile_admission
runuser -u opl -- /usr/bin/env HOME=/home/opl CODEX_HOME=/home/opl/.codex OPL_STATE_DIR=/home/opl/.local/state/opl \
  /usr/local/bin/node --input-type=module - "$payload" <<'NODE'
import { pathToFileURL } from 'node:url';
const {captureOfficialProfileAdmission}=await import(pathToFileURL(process.argv[2]+'/packages/host-kit/official-profile.mjs').href);
captureOfficialProfileAdmission({homeDir:'/home/opl',env:{HOME:'/home/opl',CODEX_HOME:'/home/opl/.codex',OPL_STATE_DIR:'/home/opl/.local/state/opl'}});
NODE
stage framework_install
if [[ -f "$payload/full-runtime/opl-offline-seed.tar.zst" && -f "$payload/full-runtime/manifest/full-package-manifest.json" ]]; then
  /usr/local/bin/node --input-type=module - "$payload" "$framework_ref" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';

const payload = process.argv[2];
const frameworkRef = process.argv[3];
const manifest = JSON.parse(fs.readFileSync(path.join(payload, 'manifest.json'), 'utf8'));
const seedArchive = path.join(payload, 'full-runtime', 'opl-offline-seed.tar.zst');
const seedManifest = path.join(payload, 'full-runtime', 'manifest', 'full-package-manifest.json');
for (const [rel, file] of [
  ['full-runtime/opl-offline-seed.tar.zst', seedArchive],
  ['full-runtime/manifest/full-package-manifest.json', seedManifest]
]) {
  const expected = manifest.files.find(item => item.path === rel)?.sha256;
  if (!expected) throw new Error(`Missing digest for ${rel}`);
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error(`Digest mismatch for ${rel}`);
}
const fullManifest = JSON.parse(fs.readFileSync(seedManifest, 'utf8'));
const fullBase = '/opt/opl/full-runtime';
const target = `${fullBase}/current`;
const tmp = `${target}.pending-${process.pid}`;
const prev = `${target}.previous-${process.pid}`;
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
const tar = spawn('tar', ['-xf', '-', '-C', tmp], { stdio: ['pipe', 'inherit', 'inherit'] });
await Promise.all([
  pipeline(fs.createReadStream(seedArchive), zlib.createZstdDecompress(), tar.stdin),
  new Promise((resolve, reject) => tar.once('close', code => code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))))
]);
fs.mkdirSync(path.join(tmp, 'manifest'), { recursive: true });
fs.copyFileSync(seedManifest, path.join(tmp, 'manifest', 'full-package-manifest.json'));
fs.writeFileSync(path.join(tmp, '.opl-full-runtime-installed.json'), JSON.stringify({
  version: fullManifest.version, manifest_sha256: manifest.files.find(i => i.path === 'full-runtime/manifest/full-package-manifest.json').sha256,
  source_kind: 'offline_seed_archive', installed_at: new Date().toISOString()
}, null, 2) + '\n');
fs.rmSync(prev, { recursive: true, force: true });
if (fs.existsSync(target)) fs.renameSync(target, prev);
fs.renameSync(tmp, target);
fs.rmSync(prev, { recursive: true, force: true });
const ownerRoot = '/home/opl/.opl/one-person-lab';
if (!fs.existsSync(path.join(ownerRoot, 'bin', 'opl'))) {
  fs.mkdirSync(path.dirname(ownerRoot), { recursive: true });
  fs.cpSync(path.join(target, 'opl'), ownerRoot, { recursive: true });
  fs.writeFileSync(path.join(ownerRoot, '.opl-framework-installed-source-identity.json'), JSON.stringify({
    schema: 'opl_framework_installed_source_identity.v1', framework_sha: frameworkRef, install_mode: 'offline_seed', identity_source: 'full_package'
  }, null, 2) + '\n');
}
for (const rel of ['bin/uv', 'uv/bin/uv', 'bin/xberg', 'bin/rg', 'bin/fd', 'bin/jq', 'bin/rtk', 'bin/officecli', 'bin/mineru-open-api']) {
  const src = path.join(target, rel);
  if (fs.existsSync(src)) {
    const dst = path.join('/usr/local/bin', path.basename(src));
    try { fs.unlinkSync(dst); } catch {}
    fs.symlinkSync(src, dst);
  }
}
NODE
  chown -R opl:opl /home/opl/.opl
else
  runuser -u opl -- /usr/bin/env HOME=/home/opl CODEX_HOME=/home/opl/.codex OPL_STATE_DIR=/home/opl/.local/state/opl OPL_CODEX_BIN=/usr/local/bin/codex \
    OPL_WORKSPACE_ROOT=/home/opl/code PATH=/usr/local/bin:/usr/bin:/bin \
    /usr/local/bin/node "$payload/desktop/windows-framework-install.mjs" "$payload"
fi

stage runtime_identity
/usr/local/bin/node --input-type=module - "$payload" <<'NODE'
import fs from 'node:fs';import crypto from 'node:crypto';import path from 'node:path';
const manifest=JSON.parse(fs.readFileSync(path.join(process.argv[2],'manifest.json'),'utf8'));
const file='/etc/opl-studio/identity.json';
let previous;try{previous=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
const identity={schema:'opl_studio_linux_runtime_identity.v1',guest_install_id:previous?.guest_install_id||crypto.randomUUID(),distribution_generation:previous?.distribution_generation||1,framework_ref:manifest.bootstrap.framework_ref};
fs.writeFileSync(file+'.pending',JSON.stringify(identity)+'\n',{mode:0o644});fs.renameSync(file+'.pending',file);
NODE
stage runtime_inspection
runuser -u opl -- /usr/local/bin/node /opt/opl/studio-bootstrap/inspect.mjs --json
