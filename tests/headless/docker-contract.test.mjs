import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("OCI carrier runs only the Node headless host with persistent non-root defaults", async () => {
  const [dockerfile, dockerignore, compose, distribution, buildPlan] = await Promise.all([
    readFile(new URL("../../Dockerfile", import.meta.url), "utf8"),
    readFile(new URL("../../.dockerignore", import.meta.url), "utf8"),
    readFile(new URL("../../compose.yaml", import.meta.url), "utf8"),
    readFile(new URL("../../docker-compose.distribution.yaml", import.meta.url), "utf8"),
    readFile(new URL("../../scripts/oci/build-plan.mjs", import.meta.url), "utf8")
  ]);
  for (const generatedPath of [".codegraph", ".playwright-cli", "out", "packaged-runtimes", "resources"]) {
    assert.ok(dockerignore.split(/\r?\n/).includes(generatedPath), `Docker build context must exclude ${generatedPath}`);
  }
  assert.ok(dockerignore.includes("!.opl-frozen-inputs/codex-cli.tgz"), "verified frozen Codex archive must remain available to the Android build stage");
  assert.match(dockerfile, /node:26-bookworm-slim@sha256:[a-f0-9]{64}/);
  const rendererBuilder = dockerfile.slice(dockerfile.indexOf("AS renderer-builder"), dockerfile.indexOf("AS production-dependencies"));
  assert.match(rendererBuilder, /COPY vendor \.\/vendor/);
  assert.match(rendererBuilder, /COPY packages \.\/packages/);
  assert.ok(rendererBuilder.indexOf("COPY packages ./packages") < rendererBuilder.indexOf("RUN npm run build:webui"), "the renderer build must receive shared Host package sources");
  assert.ok(rendererBuilder.indexOf("COPY vendor ./vendor") < rendererBuilder.indexOf("RUN npm run build:webui"), "the plugin build must receive the unmodified Superagent source");
  assert.match(rendererBuilder, /npm ci --offline --cache=\/tmp\/opl-npm-cache --logs-max=0 --ignore-scripts/);
  assert.match(rendererBuilder, /OPL_NPM_LOCK_CACHE_SHA256[\s\S]*sha256sum --check --status/);
  assert.match(rendererBuilder, /OPL_BUN_LINUX_ARM64_SHA256[\s\S]*sha256sum --check --status[\s\S]*bun-linux-aarch64\.tgz[\s\S]*bun --version/);
  const frameworkPins = [...dockerfile.matchAll(/^ARG OPL_FRAMEWORK_REF=([a-f0-9]{40})$/gm)].map(match => match[1]);
  assert.ok(frameworkPins.length > 0, "Dockerfile must declare a Framework revision");
  assert.equal(new Set(frameworkPins).size, 1, "Framework builder and runtime metadata must use the same default");
  const appPins = [...dockerfile.matchAll(/^ARG OPL_APP_REF=([a-f0-9]{40})$/gm)].map(match => match[1]);
  assert.ok(appPins.length > 0, "Dockerfile must declare an App revision");
  assert.equal(new Set(appPins).size, 1, "App profile builder and runtime metadata must use the same default");
  const frameworkBuilder = dockerfile.slice(dockerfile.indexOf("AS framework-builder"), dockerfile.indexOf("AS codex-builder"));
  assert.match(frameworkBuilder, /npm run framework:archive -- \/tmp\/opl-framework-artifact/);
  assert.match(frameworkBuilder, /WORKDIR \/opt\/opl-framework\/runtime\s+RUN tar -xzf [^\n]+--strip-components=1/);
  assert.match(frameworkBuilder, /npm ci --omit=dev --ignore-scripts/);
  assert.match(frameworkBuilder, /npm install --global --prefix \/opt\/opl-framework --omit=dev --ignore-scripts --offline \./);
  const codexBuilder = dockerfile.slice(dockerfile.indexOf("AS codex-builder"), dockerfile.indexOf("AS app-product-profile"));
  assert.match(codexBuilder, /ARG OPL_CODEX_PACKAGE_VERSION/);
  assert.match(codexBuilder, /--mount=type=bind,target=\/mnt\/build-context/);
  assert.match(codexBuilder, /\.opl-frozen-inputs\/codex-cli\.tgz/);
  assert.match(codexBuilder, /codex-linux-arm64@npm:@openai\/codex@\$\{OPL_CODEX_PACKAGE_VERSION\}-linux-arm64/);
  assert.match(codexBuilder, /\/opt\/codex\/bin\/codex --version/);
  const agyBuilder = dockerfile.slice(dockerfile.indexOf("AS agy-builder"), dockerfile.indexOf("AS app-product-profile"));
  assert.match(agyBuilder, /\.opl-frozen-inputs\/agy-cli\.tar\.gz/);
  assert.match(agyBuilder, /OPL_AGY_ARCHIVE_URL[\s\S]*sha256sum --check --status[\s\S]*tar -xOzf[\s\S]*\/opt\/agy\/bin\/agy --version/);
  assert.ok(dockerignore.split(/\r?\n/).includes("!.opl-frozen-inputs/agy-cli.tar.gz"));
  const productionDependencies = dockerfile.slice(
    dockerfile.indexOf("FROM ${NODE_IMAGE} AS production-dependencies"),
    dockerfile.indexOf("FROM ${NODE_IMAGE} AS runtime")
  );
  assert.match(productionDependencies, /COPY plugins \.\/plugins/);
  assert.match(productionDependencies, /npm ci --offline --cache=\/tmp\/opl-npm-cache --logs-max=0 --omit=dev --ignore-scripts/);
  assert.match(productionDependencies, /prune-headless-node-modules\.mjs/);
  assert.equal(compose.match(/OPL_FRAMEWORK_REF:-([a-f0-9]{40})/)?.[1], frameworkPins[0]);
  assert.equal(compose.match(/OPL_APP_REF:-([a-f0-9]{40})/)?.[1], appPins[0]);
  const runtime = dockerfile.slice(dockerfile.indexOf("FROM ${NODE_IMAGE} AS runtime"));
  assert.match(runtime, /org\.opencontainers\.image\.revision="\$\{OPL_SOURCE_REVISION\}"/);
  assert.match(runtime, /COPY (?:--link )?--from=production-dependencies --chown=(?:node:node|1000:1000) \/app\/package\.json \.\/package\.json/);
  assert.match(runtime, /COPY (?:--link )?--from=production-dependencies --chown=(?:node:node|1000:1000) \/app\/node_modules \.\/node_modules/);
  assert.match(runtime, /COPY (?:--link )?--from=renderer-builder --chown=(?:node:node|1000:1000) \/app\/plugins \.\/plugins/);
  assert.doesNotMatch(dockerfile, /^COPY[^\n]*--link[^\n]*--chown=(?![0-9]+(?::[0-9]+)?\b)/m);
  assert.match(runtime, /NARB_DISABLE_NATIVE_CACHE=1/);
  assert.match(runtime, /ca-certificates curl git gosu ripgrep fd-find jq/);
  assert.match(runtime, /ln -sf \/usr\/bin\/fdfind \/usr\/local\/bin\/fd/);
  assert.match(runtime, /COPY (?:--link )?--from=agy-builder \/opt\/agy \/opt\/agy/);
  assert.match(runtime, /COPY (?:--link )?--from=uv-builder \/uv \/uvx \/usr\/local\/bin\//);
  assert.match(runtime, /OPL_AGY_BIN=\/opt\/agy\/bin\/agy/);
  assert.match(runtime, /DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1/);
  assert.match(runtime, /PATH=\/opt\/opl-framework\/bin:\/opt\/codex\/bin:\/opt\/agy\/bin:/);
  assert.doesNotMatch(runtime, /\bbun\b/);
  const imageManifest = await readFile(new URL("../../scripts/headless/image-manifest.mjs", import.meta.url), "utf8");
  assert.match(imageManifest, /id: 'agy_cli'[\s\S]*\/opt\/agy\/bin\/agy[\s\S]*payload_path: '\/opt\/agy'/);
  assert.doesNotMatch(runtime, /org\.opencontainers\.image\.licenses/);
  assert.match(runtime, /ENTRYPOINT \["\/usr\/local\/bin\/opl-webui-entrypoint"\]/);
  assert.match(runtime, /VOLUME \["\/data", "\/projects"\]/);
  assert.match(runtime, /HEALTHCHECK[\s\S]*\/healthz/);
  assert.match(runtime, /CMD \["node", "scripts\/headless\/run\.mjs"\]/);
  const androidEntrypoint = await readFile(new URL("../../scripts/headless/android-runtime-entrypoint.sh", import.meta.url), "utf8");
  assert.match(androidEntrypoint, /OPL_HEADLESS_HOST:=127\.0\.0\.1/);
  assert.match(androidEntrypoint, /OPL_WEBUI_AUTH_MODE=password/);
  assert.match(androidEntrypoint, /OPL_WEBUI_PASSWORD_FILE/);
  assert.match(androidEntrypoint, /OPL_WEBUI_SESSION_SECRET_FILE/);
  assert.match(dockerfile, /COPY --chmod=755 scripts\/headless\/android-runtime-entrypoint\.sh \/usr\/local\/bin\/opl-android-studio/);
  assert.ok(dockerignore.split(/\r?\n/).includes("!.opl-frozen-inputs/npm-lock-cache.tar.gz"));
  assert.ok(dockerignore.split(/\r?\n/).includes("!.opl-frozen-inputs/bun-linux-aarch64.tgz"));
  assert.doesNotMatch(runtime, /electron|aionui|aioncore/i);
  assert.match(compose, /127\.0\.0\.1:\$\{OPL_APP_PORT:-4178\}/);
  assert.match(compose, /opl-data:\/data/);
  assert.match(compose, /opl-projects:\/projects/);
  for (const value of [compose, distribution]) {
    assert.match(value, /read_only: true/);
    assert.match(value, /no-new-privileges:true/);
    assert.match(value, /cap_drop:\s*\n\s*- ALL/);
    assert.match(value, /pids_limit: 512/);
    assert.match(value, /\/tmp:rw,noexec,nosuid,nodev,size=256m/);
    assert.doesNotMatch(value, /0\.0\.0\.0:\$\{OPL_APP_PORT/);
  }
  assert.match(distribution, /image: \$\{OPL_APP_IMAGE:\?immutable OPL_APP_IMAGE is required\}/);
  assert.match(distribution, /pull_policy: never/);
  assert.doesNotMatch(distribution, /\bbuild:/);
  assert.match(buildPlan, /type=oci/);
});
