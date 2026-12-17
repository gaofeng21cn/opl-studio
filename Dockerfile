# syntax=docker/dockerfile:1

ARG NODE_IMAGE=node:26-bookworm-slim@sha256:5df79989ed685e09f0a98019db4cebfb22fb9df1a53c0161664a011f7ff6b0f1
ARG OPL_CODEX_NPM_SPEC=@openai/codex@0.177.3

FROM ghcr.io/astral-sh/uv:0.13.15 AS uv-builder

FROM ${NODE_IMAGE} AS l0-tools-builder
ARG TARGETARCH
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
  case "${TARGETARCH}" in \
    amd64) \
      oc_url="https://dl.medopl.com/runtime-deps/tools/officecli/linux-x64/5454cafbe0b923c20f2869e72ec8a01783f523e697e73726bf9f61b1a039fdcd/officecli-linux-x64"; \
      oc_fallback="https://github.com/iOfficeAI/OfficeCLI/releases/download/v1.0.164/officecli-linux-x64"; \
      oc_sha="5454cafbe0b923c20f2869e72ec8a01783f523e697e73726bf9f61b1a039fdcd"; \
      rtk_url="https://dl.medopl.com/runtime-deps/tools/rtk/linux-x64/cdef84131115926a1a9c42aa4ec24cdadfac430d757f90424d3c07876aa83163/rtk-x86_64-unknown-linux-musl.tar.gz"; \
      rtk_fallback="https://github.com/rtk-ai/rtk/releases/download/v1.3.0/rtk-x86_64-unknown-linux-musl.tar.gz"; \
      rtk_sha="cdef84131115926a1a9c42aa4ec24cdadfac430d757f90424d3c07876aa83163"; \
      ;; \
    arm64) \
      oc_url="https://dl.medopl.com/runtime-deps/tools/officecli/linux-arm64/842e35581e9e5936e23e4f0bb5f458c4a92afe84d2a37462d536d5f75ea06c2a/officecli-linux-arm64"; \
      oc_fallback="https://github.com/iOfficeAI/OfficeCLI/releases/download/v1.0.164/officecli-linux-arm64"; \
      oc_sha="842e35581e9e5936e23e4f0bb5f458c4a92afe84d2a37462d536d5f75ea06c2a"; \
      rtk_url="https://github.com/rtk-ai/rtk/releases/download/v1.3.0/rtk-aarch64-unknown-linux-musl.tar.gz"; \
      rtk_fallback="https://github.com/rtk-ai/rtk/releases/download/v1.3.0/rtk-aarch64-unknown-linux-musl.tar.gz"; \
      rtk_sha="82c3f2e3e60dc11f7e2c55656ca262fd52108ebe521f5cd3cae90c6a17691dc9"; \
      ;; \
    *) exit 1 ;; \
  esac; \
  mkdir -p /opt/l0-bin /tmp/l0; \
  (curl -fsSL --proto '=https' --retry 2 --max-time 180 "${oc_url}" -o /opt/l0-bin/officecli || curl -fsSL --proto '=https' --retry 2 --max-time 180 "${oc_fallback}" -o /opt/l0-bin/officecli); \
  printf '%s  %s\n' "${oc_sha}" /opt/l0-bin/officecli | sha256sum --check --status; \
  chmod 0755 /opt/l0-bin/officecli; \
  (curl -fsSL --proto '=https' --retry 2 --max-time 180 "${rtk_url}" -o /tmp/l0/rtk.tar.gz || curl -fsSL --proto '=https' --retry 2 --max-time 180 "${rtk_fallback}" -o /tmp/l0/rtk.tar.gz); \
  printf '%s  %s\n' "${rtk_sha}" /tmp/l0/rtk.tar.gz | sha256sum --check --status; \
  tar -xzf /tmp/l0/rtk.tar.gz -C /tmp/l0; \
  install -m 0755 /tmp/l0/rtk /opt/l0-bin/rtk; \
  rm -rf /tmp/l0

FROM ${NODE_IMAGE} AS xberg-builder
ARG TARGETARCH
ARG OPL_XBERG_VERSION
ARG OPL_XBERG_ARCHIVE_URL
ARG OPL_XBERG_PLATFORM_SHA256
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
COPY scripts/oci/xberg-build-inputs.mjs /tmp/xberg-build-inputs.mjs
RUN --mount=type=bind,target=/mnt/build-context \
  set -eu; \
  case "${TARGETARCH}" in amd64) xb_arch=x64 ;; arm64) xb_arch=arm64 ;; *) exit 1 ;; esac; \
  xb_archive=/mnt/build-context/.opl-frozen-inputs/xberg-cli.tar.gz; \
  if [ ! -f "${xb_archive}" ]; then \
    if [ -z "${OPL_XBERG_ARCHIVE_URL:-}${OPL_XBERG_PLATFORM_SHA256:-}" ]; then \
      xb_input="$(node /tmp/xberg-build-inputs.mjs "${xb_arch}" --shell)"; \
      set -f; \
      set -- ${xb_input}; \
      OPL_XBERG_ARCHIVE_URL="$1"; OPL_XBERG_PLATFORM_SHA256="$2"; OPL_XBERG_VERSION="${OPL_XBERG_VERSION:-${3:-}}"; \
    fi; \
    test -n "${OPL_XBERG_ARCHIVE_URL:-}" && test -n "${OPL_XBERG_PLATFORM_SHA256:-}"; \
    xb_archive=/tmp/xberg-cli.tar.gz; \
    curl -fsSL --proto '=https' --retry 2 --max-time 180 "${OPL_XBERG_ARCHIVE_URL}" -o "${xb_archive}"; \
  fi; \
  xb_source="${OPL_XBERG_ARCHIVE_URL:-frozen:.opl-frozen-inputs/xberg-cli.tar.gz}"; \
  printf '%s  %s\n' "${OPL_XBERG_PLATFORM_SHA256}" "${xb_archive}" | sha256sum --check --status; \
  mkdir -p /opt/xberg /tmp/xberg-unpack; \
  tar -xzf "${xb_archive}" -C /tmp/xberg-unpack; \
  xb_entry="$(find /tmp/xberg-unpack -maxdepth 3 \( -type f -o -type l \) -name xberg | head -n 1)"; \
  test -n "${xb_entry}"; \
  xb_dir="$(dirname "${xb_entry}")"; \
  cp -a "${xb_dir}"/. /opt/xberg/; \
  chmod 0755 /opt/xberg/xberg; \
  if [ -f /opt/xberg/xberg.bin ]; then chmod 0755 /opt/xberg/xberg.bin; fi; \
  rm -rf /tmp/xberg-unpack /tmp/xberg-cli.tar.gz; \
  xb_ver_out="$(/opt/xberg/xberg --version)"; \
  printf '%s\n' "${xb_ver_out}"; \
  xb_ver="${OPL_XBERG_VERSION:-$(printf '%s' "${xb_ver_out}" | awk '{print $NF}')}"; \
  node -e 'require("fs").writeFileSync("/opt/xberg/metadata.json", JSON.stringify({version: process.argv[1], source: process.argv[2], archive_sha256: process.argv[3]}, null, 2) + "\n")' "${xb_ver}" "${xb_source}" "${OPL_XBERG_PLATFORM_SHA256}"

FROM ${NODE_IMAGE} AS source-builder-base
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

FROM source-builder-base AS framework-builder
ARG OPL_FRAMEWORK_REPOSITORY=https://github.com/gaofeng21cn/one-person-lab.git
ARG OPL_FRAMEWORK_REF=b0a340b8850f36bfcdb881b1e4ec706bef3fe69b
WORKDIR /src/opl-framework

RUN git init \
  && git remote add origin "${OPL_FRAMEWORK_REPOSITORY}" \
  && git fetch --depth 1 origin "${OPL_FRAMEWORK_REF}" \
  && git checkout --detach FETCH_HEAD \
  && test "$(git rev-parse HEAD)" = "${OPL_FRAMEWORK_REF}"
RUN npm ci --ignore-scripts \
  && npm run framework:archive -- /tmp/opl-framework-artifact
WORKDIR /opt/opl-framework/runtime
RUN tar -xzf /tmp/opl-framework-artifact/one-person-lab-framework-*.tar.gz --strip-components=1 \
  && npm ci --omit=dev --ignore-scripts \
  && npm install --global --prefix /opt/opl-framework --omit=dev --ignore-scripts --offline . \
  && npm cache clean --force

FROM ${NODE_IMAGE} AS codex-builder
ARG TARGETARCH
ARG OPL_CODEX_NPM_SPEC
ARG OPL_CODEX_PACKAGE_VERSION
ARG OPL_CODEX_PLATFORM_VERSION
ARG OPL_CODEX_PLATFORM_SHA256
ARG OPL_CODEX_PLATFORM_INTEGRITY
RUN --mount=type=bind,target=/mnt/build-context \
  set -eu; \
  OPL_CODEX_PACKAGE_VERSION="${OPL_CODEX_PACKAGE_VERSION:-${OPL_CODEX_NPM_SPEC##*@}}"; \
  node -e 'if (!/^\d+\.\d+\.\d+$/.test(process.argv[2]) || process.argv[1] !== "@openai/codex@" + process.argv[2]) throw new Error("Missing exact Framework-resolved Codex version")' "${OPL_CODEX_NPM_SPEC}" "${OPL_CODEX_PACKAGE_VERSION}"; \
  if [ -s /mnt/build-context/.opl-frozen-inputs/codex-cli.tgz ]; then \
    node -e 'const fs=require("fs");const c=require("crypto");const b=fs.readFileSync(process.argv[1]);const sha=c.createHash("sha256").update(b).digest("hex");const sri=`sha512-${c.createHash("sha512").update(b).digest("base64")}`;if(sha!==process.argv[2]||sri!==process.argv[3])throw new Error("Frozen Codex ARM64 archive identity mismatch")' /mnt/build-context/.opl-frozen-inputs/codex-cli.tgz "${OPL_CODEX_PLATFORM_SHA256}" "${OPL_CODEX_PLATFORM_INTEGRITY}" \
    && npm install --global --omit=optional --prefix /opt/codex "${OPL_CODEX_NPM_SPEC}" \
    && mkdir -p /opt/codex/lib/node_modules/@openai/codex-linux-arm64 \
    && tar -xzf /mnt/build-context/.opl-frozen-inputs/codex-cli.tgz --strip-components=1 -C /opt/codex/lib/node_modules/@openai/codex-linux-arm64 \
    && node -e 'const fs=require("fs");const p="/opt/codex/lib/node_modules/@openai/codex-linux-arm64/package.json";const x=JSON.parse(fs.readFileSync(p));if(x.name!=="@openai/codex"||x.version!==process.argv[1]||x.os?.[0]!=="linux"||x.cpu?.[0]!=="arm64")throw new Error("Unexpected Codex ARM64 package identity")' "${OPL_CODEX_PLATFORM_VERSION}"; \
  else \
    if [ "${TARGETARCH}" = "amd64" ]; then \
      npm install --global --prefix /opt/codex "${OPL_CODEX_NPM_SPEC}" "@openai/codex-linux-x64@npm:@openai/codex@${OPL_CODEX_PACKAGE_VERSION}-linux-x64"; \
    else \
      npm install --global --prefix /opt/codex "${OPL_CODEX_NPM_SPEC}" "@openai/codex-linux-arm64@npm:@openai/codex@${OPL_CODEX_PACKAGE_VERSION}-linux-arm64"; \
    fi; \
  fi \
  && /opt/codex/bin/codex --version
RUN npm cache clean --force

FROM ${NODE_IMAGE} AS agy-builder
ARG TARGETARCH
ARG OPL_AGY_VERSION
ARG OPL_AGY_ARCHIVE_URL
ARG OPL_AGY_PLATFORM_SHA256
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
COPY scripts/oci/agy-build-inputs.mjs /tmp/agy-build-inputs.mjs
RUN --mount=type=bind,target=/mnt/build-context \
  set -eu; \
  case "${TARGETARCH}" in amd64) agy_arch=x64 ;; arm64) agy_arch=arm64 ;; *) exit 1 ;; esac; \
  agy_archive=/mnt/build-context/.opl-frozen-inputs/agy-cli.tar.gz; \
  if [ ! -f "${agy_archive}" ]; then \
    if [ -z "${OPL_AGY_ARCHIVE_URL:-}${OPL_AGY_PLATFORM_SHA256:-}" ]; then \
      agy_input="$(node /tmp/agy-build-inputs.mjs "${agy_arch}" --shell)"; \
      set -f; \
      set -- ${agy_input}; \
      OPL_AGY_ARCHIVE_URL="$1"; OPL_AGY_PLATFORM_SHA256="$2"; OPL_AGY_VERSION="${OPL_AGY_VERSION:-${3:-}}"; \
    fi; \
    test -n "${OPL_AGY_ARCHIVE_URL:-}" && test -n "${OPL_AGY_PLATFORM_SHA256:-}"; \
    agy_archive=/tmp/agy-cli.tar.gz; \
    curl -fsSL --proto '=https' --retry 2 --max-time 180 "${OPL_AGY_ARCHIVE_URL}" -o "${agy_archive}"; \
  fi; \
  agy_source="${OPL_AGY_ARCHIVE_URL:-frozen:.opl-frozen-inputs/agy-cli.tar.gz}"; \
  printf '%s  %s\n' "${OPL_AGY_PLATFORM_SHA256}" "${agy_archive}" | sha256sum --check --status; \
  mkdir -p /opt/agy/bin; \
  tar -xOzf "${agy_archive}" antigravity > /opt/agy/bin/agy; \
  chmod 0755 /opt/agy/bin/agy; \
  agy_version="$(/opt/agy/bin/agy --version)"; \
  printf '%s\n' "${agy_version}"; \
  if [ -n "${OPL_AGY_VERSION:-}" ]; then test "${agy_version}" = "${OPL_AGY_VERSION}"; fi; \
  node -e 'require("fs").writeFileSync("/opt/agy/metadata.json", JSON.stringify({version: process.argv[1], source: process.argv[2], archive_sha256: process.argv[3]}, null, 2) + "\n")' "${agy_version}" "${agy_source}" "${OPL_AGY_PLATFORM_SHA256}"

FROM source-builder-base AS app-product-profile
ARG OPL_APP_REPOSITORY=https://github.com/gaofeng21cn/one-person-lab-app.git
ARG OPL_APP_REF=6c611eea7ef5f016322680cd625a924700ca7909
WORKDIR /src/one-person-lab-app
RUN git init \
  && git remote add origin "${OPL_APP_REPOSITORY}" \
  && git fetch --depth 1 origin "${OPL_APP_REF}" \
  && git checkout --detach FETCH_HEAD \
  && test "$(git rev-parse HEAD)" = "${OPL_APP_REF}" \
  && test -f contracts/app-product-profile.json
RUN node --experimental-strip-types --input-type=module -e "import { materializeStudioOfficialProfileResources } from './scripts/studio-official-profile-resources.ts'; materializeStudioOfficialProfileResources('/opt/opl', process.cwd());"

FROM ${NODE_IMAGE} AS renderer-builder
ARG OPL_BUN_VERSION=1.3.14
ARG OPL_BUN_LINUX_ARM64_SHA256=97631ecfb616c248a4662599c555a59e2a18140a2ec1c0038a89bff08b815169
WORKDIR /app
COPY package.json package-lock.json ./
COPY plugins ./plugins
COPY vendor ./vendor
COPY packages ./packages
RUN --mount=type=bind,target=/mnt/build-context \
  if [ -s /mnt/build-context/.opl-frozen-inputs/bun-linux-aarch64.tgz ]; then \
    echo "${OPL_BUN_LINUX_ARM64_SHA256}  /mnt/build-context/.opl-frozen-inputs/bun-linux-aarch64.tgz" | sha256sum --check --status \
    && tar -xzf /mnt/build-context/.opl-frozen-inputs/bun-linux-aarch64.tgz --strip-components=2 -C /usr/local/bin package/bin/bun \
    && chmod 0755 /usr/local/bin/bun \
    && test "$(/usr/local/bin/bun --version)" = "${OPL_BUN_VERSION}"; \
  else \
    npm install --global "bun@${OPL_BUN_VERSION}"; \
  fi \
  && npm cache clean --force
ARG OPL_NPM_LOCK_CACHE_SHA256
RUN --mount=type=bind,target=/mnt/build-context \
  if [ -s /mnt/build-context/.opl-frozen-inputs/npm-lock-cache.tar.gz ]; then \
    printf '%s  %s\n' "${OPL_NPM_LOCK_CACHE_SHA256}" /mnt/build-context/.opl-frozen-inputs/npm-lock-cache.tar.gz | sha256sum --check --status \
    && mkdir -p /tmp/opl-npm-cache \
    && tar -xzf /mnt/build-context/.opl-frozen-inputs/npm-lock-cache.tar.gz -C /tmp/opl-npm-cache \
    && npm ci --offline --cache=/tmp/opl-npm-cache --logs-max=0 --ignore-scripts \
    && rm -rf /tmp/opl-npm-cache; \
  else \
    npm ci --ignore-scripts; \
  fi
COPY LICENSE ./LICENSE
COPY contracts ./contracts
COPY scripts ./scripts
COPY desktop/deep-links.mjs ./desktop/deep-links.mjs
COPY src ./src
COPY tsconfig.json tsconfig.typecheck.json ./
RUN npm run build:webui

FROM ${NODE_IMAGE} AS production-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY plugins ./plugins
COPY packages ./packages
ARG OPL_NPM_LOCK_CACHE_SHA256
RUN --mount=type=bind,target=/mnt/build-context \
  if [ -s /mnt/build-context/.opl-frozen-inputs/npm-lock-cache.tar.gz ]; then \
    printf '%s  %s\n' "${OPL_NPM_LOCK_CACHE_SHA256}" /mnt/build-context/.opl-frozen-inputs/npm-lock-cache.tar.gz | sha256sum --check --status \
    && mkdir -p /tmp/opl-npm-cache \
    && tar -xzf /mnt/build-context/.opl-frozen-inputs/npm-lock-cache.tar.gz -C /tmp/opl-npm-cache \
    && npm ci --offline --cache=/tmp/opl-npm-cache --logs-max=0 --omit=dev --ignore-scripts \
    && rm -rf /tmp/opl-npm-cache; \
  else \
    npm ci --omit=dev --ignore-scripts \
    && npm cache clean --force; \
  fi
RUN rm -rf \
  node_modules/pnpm/pnpm node_modules/pnpm/pn node_modules/pnpm/pnpx node_modules/pnpm/pnx \
  node_modules/pnpm/pnpm.cmd node_modules/pnpm/pn.cmd node_modules/pnpm/pnpx.cmd node_modules/pnpm/pnx.cmd \
  node_modules/pnpm/pnpm.exe node_modules/pnpm/pn.exe node_modules/pnpm/pnpx.exe node_modules/pnpm/pnx.exe \
  node_modules/@deepseek-ai/dsh-experimental-inspector \
  node_modules/es-toolkit \
  node_modules/react-dom \
  node_modules/@deepseek-ai/libreoffice-kit-* \
  node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding \
  node_modules/sherpa-onnx* \
  node_modules/@napi-rs/canvas* \
  node_modules/@typescript/typescript-* \
  node_modules/elkjs/lib \
  node_modules/cytoscape-fcose/lib \
  node_modules/simple-icons/index.js \
  node_modules/simple-icons/index.mjs \
  && for pkg in mermaid cytoscape cytoscape-fcose cytoscape-cose-bilkent cose-base layout-base elkjs simple-icons lucide-react shiki dagre-d3-es khroma katex pdfjs-dist node_modules/@shikijs/* node_modules/@fortune-sheet/*; do \
    case "$pkg" in node_modules/*) dir="$pkg" ;; *) dir="node_modules/$pkg" ;; esac; \
    for sub in dist build legacy web cmaps standard_fonts wasm icons chunks; do \
      rm -rf "$dir/$sub"; \
    done; \
  done \
  && find node_modules \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete

FROM ${NODE_IMAGE} AS runtime
ARG OPL_SOURCE_REVISION=local-candidate
WORKDIR /app

LABEL org.opencontainers.image.title="One Person Lab" \
  org.opencontainers.image.description="One Person Lab headless WebUI carrier" \
  org.opencontainers.image.source="https://github.com/gaofeng21cn/opl-studio" \
  org.opencontainers.image.revision="${OPL_SOURCE_REVISION}"

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git gosu ripgrep fd-find jq python3 \
  && rm -rf /var/lib/apt/lists/* \
  && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
  && mkdir -p /data/codex /data/inputs /projects \
  && chown -R node:node /data /projects

COPY --from=framework-builder /opt/opl-framework /opt/opl-framework
COPY --from=codex-builder /opt/codex /opt/codex
COPY --from=agy-builder /opt/agy /opt/agy
COPY --from=xberg-builder /opt/xberg /opt/xberg
COPY --from=uv-builder /uv /uvx /usr/local/bin/
COPY --from=l0-tools-builder /opt/l0-bin/ /usr/local/bin/
RUN ln -sf /opt/xberg/xberg /usr/local/bin/xberg
RUN --mount=type=bind,target=/mnt/build-context \
  if [ -f /mnt/build-context/.opl-frozen-inputs/catalog-seed/opl/catalog-seed/catalog-index.json ]; then \
    mkdir -p /opt/opl/full-seed/opl \
    && cp -a /mnt/build-context/.opl-frozen-inputs/catalog-seed/opl/catalog-seed /opt/opl/full-seed/opl/; \
  elif [ -f /mnt/build-context/.opl-frozen-inputs/android-full-seed/opl/catalog-seed/catalog-index.json ]; then \
    mkdir -p /opt/opl/full-seed/opl \
    && cp -a /mnt/build-context/.opl-frozen-inputs/android-full-seed/opl/catalog-seed /opt/opl/full-seed/opl/; \
  fi
COPY --from=app-product-profile /opt/opl/resources /opt/opl/resources
COPY scripts/headless/image-manifest.mjs /tmp/image-manifest.mjs
ARG OPL_FRAMEWORK_REF=b0a340b8850f36bfcdb881b1e4ec706bef3fe69b
ARG OPL_APP_REF=6c611eea7ef5f016322680cd625a924700ca7909
ARG OPL_APP_VERSION=""
ARG OPL_CODEX_NPM_SPEC
ARG OPL_CODEX_PACKAGE_VERSION
RUN OPL_FRAMEWORK_REF="${OPL_FRAMEWORK_REF}" OPL_APP_REF="${OPL_APP_REF}" OPL_APP_VERSION="${OPL_APP_VERSION}" OPL_CODEX_NPM_SPEC="${OPL_CODEX_NPM_SPEC}" OPL_CODEX_PACKAGE_VERSION="${OPL_CODEX_PACKAGE_VERSION}" OPL_SOURCE_REVISION="${OPL_SOURCE_REVISION}" node /tmp/image-manifest.mjs \
  && rm /tmp/image-manifest.mjs
COPY --from=production-dependencies --chown=node:node /app/package.json ./package.json
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=renderer-builder --chown=node:node /app/plugins ./plugins
COPY --from=renderer-builder --chown=node:node /app/dist/webui ./dist/webui
COPY --from=renderer-builder --chown=node:node /app/scripts/headless ./scripts/headless
COPY --from=renderer-builder --chown=node:node /app/src/host ./src/host
COPY --from=renderer-builder --chown=node:node /app/packages/host-kit ./packages/host-kit
COPY --from=renderer-builder --chown=node:node /app/packages/host-contracts/thread-error.mjs ./packages/host-contracts/thread-error.mjs

ENV NODE_ENV=production \
  NARB_DISABLE_NATIVE_CACHE=1 \
  HOME=/data \
  CODEX_HOME=/data/codex \
  OPL_DATA_DIR=/data \
  OPL_IMAGE_MANIFEST_PATH=/opt/opl/image-manifest.json \
  OPL_IMAGE_SEED_DIR=/opt/opl/seed \
  OPL_OFFICIAL_PROFILE_RESOURCES=/opt/opl/resources \
  OPL_PROJECTS_DIR=/projects \
  OPL_WORKSPACE_ROOT=/projects \
  OPL_STUDIO_CODEX_CWD=/projects \
  OPL_CODEX_BIN=/opt/codex/bin/codex \
  OPL_AGY_BIN=/opt/agy/bin/agy \
  DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1 \
  OPL_MIRROR_BASE_URL=https://dl.medopl.com \
  OPL_APP_OPL_BIN=/opt/opl-framework/bin/opl \
  OPL_FRAMEWORK_PACKAGE_ROOT=/opt/opl-framework/runtime \
  OPL_HEADLESS_HOST=0.0.0.0 \
  OPL_HEADLESS_PORT=3000 \
  OPL_HEADLESS_SHUTDOWN_TIMEOUT_MS=8000 \
  OPL_NATIVE_WORKBENCH_READ_ONLY=0 \
  PATH=/opt/opl-framework/bin:/opt/codex/bin:/opt/agy/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

VOLUME ["/data", "/projects"]
EXPOSE 3000
USER root
COPY scripts/headless/docker-entrypoint.sh /usr/local/bin/opl-webui-entrypoint
RUN chmod 755 /usr/local/bin/opl-webui-entrypoint
USER node
ENTRYPOINT ["/usr/local/bin/opl-webui-entrypoint"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "--input-type=module", "-e", "import { resolveWebBindAddress } from './src/host/dsh/host.mjs'; const host=resolveWebBindAddress(process.env.OPL_HEADLESS_HOST); fetch('http://'+(host.includes(':')?'['+host+']':host)+':'+process.env.OPL_HEADLESS_PORT+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "scripts/headless/run.mjs"]

# Android PRoot entrypoint. Android creates private WebUI secrets in /data
# before starting Studio, which listens only on Android loopback.
COPY --chmod=755 scripts/headless/android-runtime-entrypoint.sh /usr/local/bin/opl-android-studio
