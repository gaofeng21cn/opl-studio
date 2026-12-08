import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function writeWebUiImageManifests(env = process.env) {
  const outputRoot = env.OPL_IMAGE_MANIFEST_ROOT || '/opt/opl';
  const containerRoot = '/opt/opl';
  const oplBin = env.OPL_FRAMEWORK_BIN || '/opt/opl-framework/bin/opl';
  const agyRoot = env.OPL_AGY_ROOT || '/opt/agy';
  const agyBin = env.OPL_AGY_BIN_PATH || `${agyRoot}/bin/agy`;
  const agyMeta = fs.existsSync(`${agyRoot}/metadata.json`)
    ? JSON.parse(fs.readFileSync(`${agyRoot}/metadata.json`, 'utf8'))
    : {};
  const agyBytes = fs.existsSync(agyBin) && fs.statSync(agyBin).size > 0 ? fs.readFileSync(agyBin) : null;
  const agySha256 = agyBytes ? crypto.createHash('sha256').update(agyBytes).digest('hex') : '';
  fs.mkdirSync(`${outputRoot}/seed`, { recursive: true });
  const write = (name, value) => fs.writeFileSync(`${outputRoot}/${name}`, JSON.stringify(value, null, 2) + '\n');
  write('image-manifest.json', {
    schema: 'dev.onepersonlab.opl-webui-image-manifest.v2',
    image_role: 'opl_webui_runtime_image', application_host: 'opl-studio',
    base_image_family: 'node:26-bookworm-slim',
    webui_package: { name: 'opl-studio', source_commit: env.OPL_SOURCE_REVISION },
    app_source_commit: env.OPL_APP_REF,
    data_dir: '/data', projects_dir: '/projects', seed_dir: `${containerRoot}/seed`,
    seed_metadata: `${containerRoot}/seed/metadata.json`, seed_strategy: 'payload_preheated',
    official_profile_resources: `${containerRoot}/resources/opl-official-profile`,
  });
  write('seed/metadata.json', {
    schema: 'dev.onepersonlab.opl-webui-image-seed.v2',
    data_dir: '/data', projects_dir: '/projects', strategy: 'payload_preheated',
    components: [
      { id: 'opl_framework', version: env.OPL_FRAMEWORK_VERSION || execFileSync(oplBin, ['--version'], { encoding: 'utf8' }).trim(), source: 'gaofeng21cn/one-person-lab', source_fingerprint: env.OPL_FRAMEWORK_REF, payload_path: '/opt/opl-framework', receipt_kind: 'embedded_runtime' },
      { id: 'codex_cli', version: env.OPL_CODEX_PACKAGE_VERSION || env.OPL_CODEX_NPM_SPEC?.split('@').at(-1), source: env.OPL_CODEX_NPM_SPEC, source_fingerprint: env.OPL_CODEX_NPM_SPEC, payload_path: '/opt/codex', receipt_kind: 'embedded_runtime' },
      ...(agyBytes ? [{
        id: 'agy_cli',
        version: (typeof agyMeta.version === 'string' && agyMeta.version.trim())
          || execFileSync(agyBin || '/opt/agy/bin/agy', ['--version'], { encoding: 'utf8' }).trim(),
        source: (typeof agyMeta.source === 'string' && agyMeta.source.trim()) || 'antigravity-cli',
        sha256: agySha256,
        source_fingerprint: (typeof agyMeta.archive_sha256 === 'string' && agyMeta.archive_sha256.trim()) || agySha256,
        size_bytes: agyBytes.byteLength,
        payload_path: '/opt/agy',
        receipt_kind: 'embedded_runtime'
      }] : []),
    ],
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeWebUiImageManifests();
}
