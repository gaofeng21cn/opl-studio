#!/bin/sh
set -eu

: "${OPL_WEBUI_PASSWORD_FILE:=/data/.opl-studio/webui-password}"
: "${OPL_WEBUI_SESSION_SECRET_FILE:=/data/.opl-studio/webui-session-secret}"
: "${OPL_HEADLESS_HOST:=127.0.0.1}"
: "${OPL_HEADLESS_PORT:=0}"

export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-/data/.config}"
export XDG_DATA_HOME="${XDG_DATA_HOME:-/data/.local/share}"
export XDG_STATE_HOME="${XDG_STATE_HOME:-/data/.local/state}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/data/.cache}"
export DSH_HOME="${DSH_HOME:-/data/.dsh}"
export OPL_RUNTIME_ROOT="${OPL_RUNTIME_ROOT:-${XDG_STATE_HOME}/opl/runtime}"
mkdir -p /data/codex /data/inputs /data/.opl-studio "${XDG_CONFIG_HOME}" "${XDG_DATA_HOME}" "${XDG_CACHE_HOME}" "${DSH_HOME}" "${OPL_RUNTIME_ROOT}" /projects
for secret_file in "$OPL_WEBUI_PASSWORD_FILE" "$OPL_WEBUI_SESSION_SECRET_FILE"; do
  if [ ! -s "$secret_file" ]; then
    printf '%s\n' "One Person Lab Android requires Android-generated WebUI secrets under /data/.opl-studio." >&2
    exit 78
  fi
  if [ "$(wc -c < "$secret_file")" -lt 32 ]; then
    printf '%s\n' "One Person Lab Android WebUI secrets must each contain at least 32 bytes." >&2
    exit 78
  fi
done

export OPL_HEADLESS_HOST OPL_HEADLESS_PORT
export OPL_WEBUI_DEPLOYMENT_MODE=local OPL_WEBUI_AUTH_MODE=password OPL_WEBUI_USERNAME=opl
export OPL_WEBUI_PASSWORD_FILE OPL_WEBUI_SESSION_SECRET_FILE
export NODE_ENV=production
export HOME=/data CODEX_HOME=/data/codex OPL_DATA_DIR=/data
export OPL_IMAGE_MANIFEST_PATH=/opt/opl/image-manifest.json
export OPL_IMAGE_SEED_DIR=/opt/opl/seed
export OPL_OFFICIAL_PROFILE_RESOURCES=/opt/opl/resources
export OPL_PROJECTS_DIR=/projects OPL_WORKSPACE_ROOT=/projects OPL_STUDIO_CODEX_CWD=/projects
export OPL_CODEX_RUNTIME_SOURCE="${OPL_CODEX_RUNTIME_SOURCE:-opl_managed_current}"
export OPL_AGY_RUNTIME_SOURCE="${OPL_AGY_RUNTIME_SOURCE:-opl_managed_current}"
export OPL_CODEX_BIN="${OPL_CODEX_BIN:-/opt/codex/bin/codex}"
export OPL_AGY_BIN="${OPL_AGY_BIN:-/opt/agy/bin/agy}"
export OPL_MIRROR_BASE_URL="${OPL_MIRROR_BASE_URL:-https://dl.medopl.com}"
if [ -f /opt/opl/full-seed/opl/catalog-seed/catalog-index.json ]; then
  export OPL_FULL_RUNTIME_HOME="${OPL_FULL_RUNTIME_HOME:-/opt/opl/full-seed}"
fi
export DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1
if [ -f /app/scripts/headless/reconcile-opl-base-slot.mjs ]; then
  node /app/scripts/headless/reconcile-opl-base-slot.mjs --runtime-root "${OPL_RUNTIME_ROOT}" --seed-dir /opt/opl-framework/runtime --quiet || true
fi
if [ -x "${OPL_RUNTIME_ROOT}/current/bin/opl" ] && [ -d "${OPL_RUNTIME_ROOT}/current/opl" ]; then
  export OPL_APP_OPL_BIN="${OPL_RUNTIME_ROOT}/current/bin/opl"
  export OPL_FRAMEWORK_PACKAGE_ROOT="${OPL_RUNTIME_ROOT}/current/opl"
  export OPL_FRAMEWORK_UPDATE_TARGET_ROOT="${OPL_RUNTIME_ROOT}/current/opl"
else
  export OPL_APP_OPL_BIN="${OPL_APP_OPL_BIN:-/opt/opl-framework/bin/opl}"
  export OPL_FRAMEWORK_PACKAGE_ROOT="${OPL_FRAMEWORK_PACKAGE_ROOT:-/opt/opl-framework/runtime}"
fi
export OPL_STUDIO_MANAGED_UPDATES="${OPL_STUDIO_MANAGED_UPDATES:-1}"
export OPL_HEADLESS_ALLOW_SELF_RESTART="${OPL_HEADLESS_ALLOW_SELF_RESTART:-1}"
export OPL_NATIVE_WORKBENCH_READ_ONLY=0 NARB_DISABLE_NATIVE_CACHE=1
mkdir -p /data/.opl-studio/node-compile-cache
export NODE_COMPILE_CACHE="${NODE_COMPILE_CACHE:-/data/.opl-studio/node-compile-cache}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1536}"
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-4}"
export MALLOC_ARENA_MAX="${MALLOC_ARENA_MAX:-2}"
export PATH="${OPL_RUNTIME_ROOT}/current/bin:/opt/opl-framework/bin:/opt/codex/bin:/opt/agy/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

cd /app
exec node scripts/headless/run.mjs
