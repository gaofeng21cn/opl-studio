#!/bin/sh
set -eu

: "${OPL_WEBUI_PASSWORD_FILE:=/data/.opl-studio/webui-password}"
: "${OPL_WEBUI_SESSION_SECRET_FILE:=/data/.opl-studio/webui-session-secret}"
: "${OPL_HEADLESS_HOST:=127.0.0.1}"
: "${OPL_HEADLESS_PORT:=0}"

mkdir -p /data/codex /data/inputs /data/.opl-studio /projects
for secret_file in "$OPL_WEBUI_PASSWORD_FILE" "$OPL_WEBUI_SESSION_SECRET_FILE"; do
  if [ ! -s "$secret_file" ]; then
    printf '%s\n' "OPL Link Studio requires Android-generated WebUI secrets under /data/.opl-studio." >&2
    exit 78
  fi
  if [ "$(wc -c < "$secret_file")" -lt 32 ]; then
    printf '%s\n' "OPL Link Studio WebUI secrets must each contain at least 32 bytes." >&2
    exit 78
  fi
done

export OPL_HEADLESS_HOST OPL_HEADLESS_PORT
export OPL_WEBUI_DEPLOYMENT_MODE=local OPL_WEBUI_AUTH_MODE=password OPL_WEBUI_USERNAME=opl
export OPL_WEBUI_PASSWORD_FILE OPL_WEBUI_SESSION_SECRET_FILE
export NODE_ENV=production
export HOME=/data CODEX_HOME=/data/codex OPL_DATA_DIR=/data
export OPL_PROJECTS_DIR=/projects OPL_WORKSPACE_ROOT=/projects OPL_STUDIO_CODEX_CWD=/projects
export OPL_CODEX_BIN=/opt/codex/bin/codex OPL_APP_OPL_BIN=/opt/opl-framework/bin/opl
export OPL_NATIVE_WORKBENCH_READ_ONLY=0 NARB_DISABLE_NATIVE_CACHE=1
export PATH=/opt/opl-framework/bin:/opt/codex/bin:/usr/local/bin:/usr/bin:/bin

cd /app
exec node scripts/headless/run.mjs
