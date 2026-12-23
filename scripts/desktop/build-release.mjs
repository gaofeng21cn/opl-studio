import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { parse, stringify } from 'yaml';
import semver from 'semver';
import { validateWslHostPayload } from './prepare-wsl-host-payload.mjs';
import { fullBuildEnvironment } from './full-payload.mjs';
import { computeDesktopShellFingerprint, isValidShellFingerprint } from './shell-fingerprint.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function resolveStableBuildPlan(argv, env = process.env, host = { platform: process.platform, arch: process.arch }) {
  let arch = host.arch, platform = host.platform, directoryOnly = false, reuseRenderer = false;
  const builderOptions = [];
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      tokens: true,
      options: {
        'dir-only': { type: 'boolean' },
        'skip-vite': { type: 'boolean' },
        platform: { type: 'string' },
        arch: { type: 'string' },
        'config.nsis.differentialPackage': { type: 'string' }
      }
    });
  } catch (error) {
    const token = error.message.match(/'([^']+)'/)?.[1]?.split(' ')[0] ?? argv[0];
    throw new Error(`Unsupported Stable build option: ${token}`);
  }
  for (const token of parsed.tokens) {
    if (token.kind === 'positional') {
      if (['x64', 'arm64', 'universal'].includes(token.value)) arch = token.value;
      else throw new Error(`Unsupported Stable build option: ${token.value}`);
    } else if (token.kind === 'option') {
      if (token.name === 'dir-only') directoryOnly = true;
      else if (token.name === 'skip-vite') reuseRenderer = true;
      else if (token.name === 'platform') platform = token.value;
      else if (token.name === 'arch') arch = token.value;
      else if (token.name === 'config.nsis.differentialPackage' && token.inlineValue && (token.value === 'true' || token.value === 'false')) builderOptions.push(`--config.nsis.differentialPackage=${token.value}`);
      else throw new Error(`Unsupported Stable build option: ${token.rawName}${token.inlineValue ? `=${token.value}` : ''}`);
    } else {
      throw new Error('Unsupported Stable build option: --');
    }
  }
  if (!['darwin', 'win32', 'linux'].includes(platform) || !['arm64', 'x64', 'universal'].includes(arch)
    || (arch === 'universal' && platform !== 'darwin')) throw new Error('Unsupported release platform or architecture');
  const display = env.OPL_RELEASE_VERSION, machine = env.OPL_UPDATER_VERSION;
  if (!semver.valid(display) || !semver.valid(machine)) throw new Error('App release controller must provide display and updater versions');
  const explicitShellFp = env.OPL_SHELL_FINGERPRINT?.trim();
  if (explicitShellFp && !isValidShellFingerprint(explicitShellFp)) {
    throw new Error('OPL_SHELL_FINGERPRINT must use sha256:<64-hex>');
  }
  const shellFingerprint = explicitShellFp || computeDesktopShellFingerprint({ studioRoot: root }).fingerprint;
  const commandEnvironment = { ...env, OPL_DESKTOP_RELEASE_IDENTITY: 'stable', OPL_SHELL_FINGERPRINT: shellFingerprint };
  if (platform === 'darwin' && typeof commandEnvironment.CSC_NAME === 'string') {
    commandEnvironment.CSC_NAME = commandEnvironment.CSC_NAME.trim().replace(/^Developer ID Application:\s*/i, '');
  }
  const appleId = env.APPLE_ID || env.appleId;
  const applePassword = env.APPLE_APP_SPECIFIC_PASSWORD || env.appleIdPassword;
  const appleTeam = env.APPLE_TEAM_ID || env.teamId;
  if (platform === 'darwin' && env.OPL_REQUIRE_MACOS_GATEKEEPER === 'true' && (!appleId || !applePassword || !appleTeam)) throw new Error('Stable App notarization credentials are required');
  const deferMacosNotarization = platform === 'darwin' && env.OPL_MACOS_DEFER_NOTARIZATION === 'true';
  if (deferMacosNotarization) {
    for (const key of ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'appleId', 'appleIdPassword', 'teamId']) {
      delete commandEnvironment[key];
    }
  } else if (appleId && applePassword && appleTeam) {
    Object.assign(commandEnvironment, { APPLE_ID: appleId, APPLE_APP_SPECIFIC_PASSWORD: applePassword, APPLE_TEAM_ID: appleTeam });
  }
  const platformFlag = platform === 'darwin' ? '--mac' : platform === 'win32' ? '--win' : '--linux';
  const macTargets = platform === 'darwin' && deferMacosNotarization && !directoryOnly ? ['dmg'] : [];
  const args = [platformFlag, ...macTargets, ...(directoryOnly ? ['--dir'] : []), `--${arch}`, '--config', 'electron-builder.stable.yml',
    `--config.extraMetadata.version=${machine}`, `--config.extraMetadata.oplReleaseVersion=${display}`,
    `--config.extraMetadata.oplShellFingerprint=${shellFingerprint}`, '--publish', 'never',
    ...(deferMacosNotarization ? ['--config.mac.notarize=false'] : []), ...builderOptions];
  // Preserve the existing Linux installer namespace (x64, rather than Debian's amd64 or AppImage's x86_64).
  if (platform === 'linux') {
    const linuxArtifactName = `One-Person-Lab-${display}-linux-${arch}.` + "${ext}";
    args.push(`--config.linux.artifactName=${linuxArtifactName}`);
    args.push(`--config.appImage.artifactName=${linuxArtifactName}`);
  }
  return { platform, arch, directoryOnly, deferMacosNotarization, reuseRenderer, display, machine, shellFingerprint, args, env: commandEnvironment };
}

export function finalizeStableMetadata({ outputRoot, plan }) {
  if (plan.directoryOnly) return;
  if (plan.platform === 'linux') {
    const appImageName = `One-Person-Lab-${plan.display}-linux-${plan.arch}.AppImage`;
    const debName = `One-Person-Lab-${plan.display}-linux-${plan.arch}.deb`;
    const metadata = plan.arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${plan.arch}.yml`;
    const metadataPath = path.join(outputRoot, metadata);
    if (fs.existsSync(path.join(outputRoot, appImageName))) {
      const appImageFile = path.join(outputRoot, appImageName);
      const bytes = fs.readFileSync(appImageFile);
      if (!bytes.length) throw new Error('Stable Linux updater requires a nonempty AppImage');
      const sha512 = crypto.createHash('sha512').update(bytes).digest('base64');
      const blockmapPath = `${appImageFile}.blockmap`;
      const blockMapSize = fs.existsSync(blockmapPath) ? fs.statSync(blockmapPath).size : undefined;
      let feed = fs.existsSync(metadataPath) ? parse(fs.readFileSync(metadataPath, 'utf8')) : null;
      if (!feed || typeof feed !== 'object') {
        feed = {
          version: plan.machine,
          files: [{ url: appImageName, sha512, size: bytes.length, ...(blockMapSize ? { blockMapSize } : {}) }],
          path: appImageName,
          sha512,
        };
      }
      if (feed.version !== plan.machine) throw new Error('Stable Linux updater machine version mismatch');
      if (blockMapSize && Array.isArray(feed.files)) {
        const entry = feed.files.find((item) => item?.url === appImageName);
        if (entry && !entry.blockMapSize) entry.blockMapSize = blockMapSize;
      }
      if (plan.shellFingerprint) feed.oplShellFingerprint = plan.shellFingerprint;
      fs.writeFileSync(metadataPath, stringify(feed));
      return;
    }
    const file = path.join(outputRoot, debName);
    const bytes = fs.readFileSync(file);
    if (!bytes.length) throw new Error('Stable Linux updater requires a nonempty DEB');
    const sha512 = crypto.createHash('sha512').update(bytes).digest('base64');
    fs.writeFileSync(metadataPath, stringify({ version: plan.machine,
      ...(plan.shellFingerprint ? { oplShellFingerprint: plan.shellFingerprint } : {}),
      files: [{ url: debName, sha512, size: bytes.length }], path: debName, sha512 }));
    return;
  }
  const metadata = plan.platform === 'darwin' ? 'latest-mac.yml' : plan.arch === 'arm64' ? 'latest-arm64.yml' : 'latest.yml';
  const primary = path.join(outputRoot, metadata);
  const alias = plan.platform === 'darwin' && plan.arch === 'arm64' ? path.join(outputRoot, 'latest-arm64-mac.yml') : null;
  if (plan.platform === 'darwin' && plan.deferMacosNotarization && !fs.existsSync(primary) && !(alias && fs.existsSync(alias))) {
    return;
  }
  if (!fs.existsSync(primary) && alias && fs.existsSync(alias)) fs.copyFileSync(alias, primary);
  const feed = parse(fs.readFileSync(primary, 'utf8'));
  if (feed.version !== plan.machine) throw new Error('Stable updater machine version mismatch');
  if (plan.shellFingerprint) feed.oplShellFingerprint = plan.shellFingerprint;
  const bytes = stringify(feed);
  if (alias) fs.writeFileSync(alias, bytes);
  fs.writeFileSync(primary, bytes);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = resolveStableBuildPlan(process.argv.slice(2));
  Object.assign(plan.env, fullBuildEnvironment({ appRoot: plan.env.OPL_APP_REPO_ROOT, studioRoot: root, env: plan.env, releaseIdentity: plan }));
  if (plan.platform === 'win32') validateWslHostPayload(path.join(root, 'resources/opl-wsl-host'), process.env.OPL_SHELL_SOURCE_REF);
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: plan.env, releaseIdentity: plan });
    if (result.status !== 0) throw new Error(`${path.basename(command)} failed (${result.status})`);
  };
  run(process.execPath, ['scripts/build-desktop.mjs', ...(plan.reuseRenderer ? ['--reuse-required'] : [])]);
  const builderEntry = path.join(root, 'node_modules/electron-builder/cli.js');
  run(process.execPath, [builderEntry, ...plan.args]);
  finalizeStableMetadata({ outputRoot: path.join(root, 'out'), plan });
}
