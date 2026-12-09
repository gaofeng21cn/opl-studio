#!/bin/sh
set -eu
# Older OPL images wrote the App data volume as root. Repair only root-owned
# entries in that App-owned volume; never recurse into user project files.
if [ "$(id -u)" = 0 ]; then
  mkdir -p /data/codex /data/inputs /projects
  find /data -xdev -uid 0 -exec chown -h node:node {} +
  if [ "$(stat -c %u /projects)" = 0 ]; then chown node:node /projects; fi
  exec gosu node "$0" "$@"
fi
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-/data/.config}"
export XDG_DATA_HOME="${XDG_DATA_HOME:-/data/.local/share}"
export XDG_STATE_HOME="${XDG_STATE_HOME:-/data/.local/state}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/data/.cache}"
export DSH_HOME="${DSH_HOME:-/data/.dsh}"
export OPL_RUNTIME_ROOT="${OPL_RUNTIME_ROOT:-${XDG_STATE_HOME}/opl/runtime}"
mkdir -p /data/codex /data/inputs "${XDG_CONFIG_HOME}" "${XDG_DATA_HOME}" "${XDG_CACHE_HOME}" "${DSH_HOME}" "${OPL_RUNTIME_ROOT}" 2>/dev/null || true
if [ -f /opt/opl/full-seed/opl/catalog-seed/catalog-index.json ]; then
  export OPL_FULL_RUNTIME_HOME="${OPL_FULL_RUNTIME_HOME:-/opt/opl/full-seed}"
fi
if [ -f /app/scripts/headless/reconcile-opl-base-slot.mjs ] && [ -w "${OPL_RUNTIME_ROOT}" ]; then
  node /app/scripts/headless/reconcile-opl-base-slot.mjs --runtime-root "${OPL_RUNTIME_ROOT}" --seed-dir /opt/opl-framework/runtime --quiet || true
fi
if [ -x "${OPL_RUNTIME_ROOT}/current/bin/opl" ] && [ -d "${OPL_RUNTIME_ROOT}/current/opl" ]; then
  export OPL_APP_OPL_BIN="${OPL_RUNTIME_ROOT}/current/bin/opl"
  export OPL_FRAMEWORK_PACKAGE_ROOT="${OPL_RUNTIME_ROOT}/current/opl"
  export OPL_FRAMEWORK_UPDATE_TARGET_ROOT="${OPL_RUNTIME_ROOT}/current/opl"
  export PATH="${OPL_RUNTIME_ROOT}/current/bin:${PATH:-/opt/opl-framework/bin:/opt/codex/bin:/opt/agy/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"
fi
# Legacy cloud deployments already supply a password but no separate signing
# secret. Persist a private random key so their compose file remains usable.
if [ "${OPL_WEBUI_AUTH_MODE:-}" = password ] || [ "${OPL_WEBUI_DEPLOYMENT_MODE:-}" = cloud ]; then
  if [ -z "${OPL_WEBUI_SESSION_SECRET:-}" ] && [ -z "${OPL_WEBUI_SESSION_SECRET_FILE:-}" ]; then
    export OPL_WEBUI_SESSION_SECRET_FILE=/data/.opl-studio/webui-session-secret
    node -e 'const fs=require("fs"); fs.mkdirSync("/data/.opl-studio",{recursive:true,mode:448}); try { fs.writeFileSync(process.env.OPL_WEBUI_SESSION_SECRET_FILE,require("crypto").randomBytes(48).toString("base64url"),{flag:"wx",mode:384}); } catch(e) { if(e.code!=="EEXIST")throw e; }'
  fi
fi
exec "$@"
