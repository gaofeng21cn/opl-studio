import { buildDshPlugins } from "../build-dsh-plugins.mjs";
import { pruneHeadlessNodeModules } from "../oci/prune-headless-node-modules.mjs";
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function payloadFiles(directory, relative = '') {
  return fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const name = path.posix.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Windows guest Host payload forbids symlink ${name}`);
    if (entry.isDirectory()) return payloadFiles(directory, name);
    if (!entry.isFile()) throw new Error(`Windows guest Host payload forbids special file ${name}`);
    return name === 'manifest.json' ? [] : [{ path: name, sha256: sha256(fs.readFileSync(path.join(directory, name))) }];
  });
}

const PACKAGER_EXCLUDED_NODE_MODULES_NAMES = new Set([
  '.gitkeep',
  '.gitignore',
  '.gitattributes',
  '.npmignore',
  '.DS_Store',
  'thumbs.db',
]);
const PACKAGER_EXCLUDED_NODE_MODULES_PREFIXES = [
  'node_modules/sherpa-onnx',
  'node_modules/@napi-rs/canvas',
  'node_modules/@roamhq',
  'node_modules/@mermaid-js',
];
const PACKAGER_EXCLUDED_EXACT_PACKAGES = [
  'node_modules/@deepseek-ai/dsh-experimental-inspector',
  'node_modules/es-toolkit',
  'node_modules/react-dom',
];
const PNPM_DUPLICATE_BIN_RE = /^node_modules\/pnpm\/(?:pnpm|pn|pnpx|pnx)(?:\.(?:cmd|exe))?$/;

const WSL_EXCLUDED_BROWSER_SUBDIRS_PACKAGES = new Set([
  'mermaid',
  'cytoscape',
  'cytoscape-fcose',
  'cytoscape-cose-bilkent',
  'cose-base',
  'layout-base',
  'elkjs',
  'simple-icons',
  'lucide-react',
  'shiki',
  'dagre-d3-es',
  'khroma',
  'katex',
  'pdfjs-dist',
]);
const WSL_EXCLUDED_BROWSER_SUBDIR_NAMES = new Set([
  'dist',
  'build',
  'legacy',
  'web',
  'cmaps',
  'standard_fonts',
  'wasm',
  'icons',
  'chunks',
]);
const WSL_EXCLUDED_NON_RUNTIME_DIR_NAMES = new Set([
  'test',
  'tests',
  '__tests__',
  'example',
  'examples',
  'benchmark',
  'benchmarks',
  'docs',
  'doc',
  'demo',
  'demos',
  '.github',
  'website',
]);
const WSL_EXCLUDED_DOC_BASENAME_RE = /^(?:README|CHANGELOG|CHANGES|HISTORY|CONTRIBUTING|AUTHORS)\./i;
const WSL_EXCLUDED_EXT_RE = /\.(?:map|d\.ts|d\.mts|d\.cts|flow|pdb|ipdb|iobj|ilk|exp|lib|cc|cpp|cxx|c|h|hpp|hxx|gyp|gypi|o|obj|a)$/i;

export function isPackagerExcludedNodeModulesEntry(relativePath) {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+/, '');
  if (normalized !== 'node_modules' && !normalized.startsWith('node_modules/')) return false;
  const base = path.posix.basename(normalized);
  if (PACKAGER_EXCLUDED_NODE_MODULES_NAMES.has(base)) return true;
  if (normalized.startsWith('node_modules/@deepseek-ai/libreoffice-kit-')) return true;
  if (
    normalized === 'node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding'
    || normalized.startsWith('node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/')
  ) {
    return true;
  }
  if (PNPM_DUPLICATE_BIN_RE.test(normalized)) return true;
  if (PACKAGER_EXCLUDED_EXACT_PACKAGES.some((pkg) => normalized === pkg || normalized.startsWith(`${pkg}/`))) {
    return true;
  }
  if (PACKAGER_EXCLUDED_NODE_MODULES_PREFIXES.some((prefix) => (
    normalized === prefix
    || normalized.startsWith(`${prefix}/`)
    || normalized.startsWith(`${prefix}-`)
  ))) {
    return true;
  }
  if (/\/prebuilds\/(?:darwin|win32|android)-[^/]+(?:\/|$)/.test(normalized)) return true;
  const parts = normalized.split('/');
  const lastNmIndex = parts.lastIndexOf('node_modules');
  const afterNm = parts.slice(lastNmIndex + 1);
  // Ignore non-runtime directories only at package top level (never deep runtime dirs like yaml/dist/doc or @iconify/utils/lib/emoji/test).
  const pkgName = afterNm[0]?.startsWith('@') && afterNm[1] ? `${afterNm[0]}/${afterNm[1]}` : afterNm[0];
  const insidePkgParts = afterNm.slice(afterNm[0]?.startsWith('@') ? 2 : 1);
  if (insidePkgParts.length > 0 && WSL_EXCLUDED_NON_RUNTIME_DIR_NAMES.has(insidePkgParts[0])) return true;
  if (WSL_EXCLUDED_EXT_RE.test(base) || WSL_EXCLUDED_DOC_BASENAME_RE.test(base)) return true;
  const isBrowserLib = pkgName && (
    WSL_EXCLUDED_BROWSER_SUBDIRS_PACKAGES.has(pkgName)
    || pkgName.startsWith('@shikijs/')
    || pkgName.startsWith('@fortune-sheet/')
  );
  if (isBrowserLib && insidePkgParts.length > 0) {
    if (WSL_EXCLUDED_BROWSER_SUBDIR_NAMES.has(insidePkgParts[0])) return true;
    if ((pkgName === 'elkjs' || pkgName === 'cytoscape-fcose') && insidePkgParts[0] === 'lib') return true;
    if (pkgName === 'simple-icons' && (insidePkgParts[0] === 'index.js' || insidePkgParts[0] === 'index.mjs')) return true;
  }
  return false;
}

export function copyMaterializedTree(source, destination, root, ancestors = new Set(), relative = '') {
  if (relative && isPackagerExcludedNodeModulesEntry(relative)) return;
  const real = fs.realpathSync(source);
  if (real !== root && !real.startsWith(root + path.sep)) throw new Error('Guest Host dependency link escapes its build root');
  const stat = fs.statSync(real);
  if (stat.isDirectory()) {
    if (ancestors.has(real)) throw new Error('Guest Host dependency link contains a cycle');
    const next = new Set([...ancestors, real]);
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(real)) {
      const nextRelative = relative ? path.posix.join(relative, entry) : entry;
      copyMaterializedTree(path.join(real, entry), path.join(destination, entry), root, next, nextRelative);
    }
  } else if (stat.isFile()) {
    fs.copyFileSync(real, destination);
    fs.chmodSync(destination, stat.mode);
  } else throw new Error('Guest Host dependency contains a special file');
}

export function writeNodeCommandWrappers(nodeRoot) {
  for (const name of ['npm', 'npx']) {
    fs.writeFileSync(path.join(nodeRoot, 'bin', name), `#!/bin/sh\nnode_bin=$(dirname "$(readlink -f "$0")")\nexec "$node_bin/node" "$node_bin/../lib/node_modules/npm/bin/${name}-cli.js" "$@"\n`, { mode: 0o755 });
  }
}

export function resolveWindowsBootstrapPins(policy, qualification, resolved) {
  if (policy.schema !== 'opl_app_windows_bootstrap_pins.v1' || policy.platform !== 'linux' || policy.arch !== 'x64'
    || resolved?.schema_version !== 'opl.resolved-dependency-releases.v1' || resolved.platform !== 'linux' || resolved.architecture !== 'x64') {
    throw new Error('Windows bootstrap requires the frozen Framework Linux x64 resolution');
  }
  const find = id => {
    const entries = resolved.dependencies.filter(entry => entry.dependency_id === id);
    if (entries.length !== 1) throw new Error(`Windows bootstrap resolution is missing exact ${id}`);
    return entries[0];
  };
  const node = find(policy.node.dependency_id);
  const codex = find(policy.codex.dependency_id);
  const platform = codex.install_metadata?.npm_platform;
  if (qualification.runtime_payloads?.codex_cli?.dependency_id !== codex.dependency_id
    || !/^\d+\.\d+\.\d+$/.test(node.version ?? '') || !/^\d+\.\d+\.\d+$/.test(codex.version ?? '')
    || node.archive_url !== `https://nodejs.org/dist/v${node.version}/node-v${node.version}-linux-x64.tar.gz`
    || platform?.package !== '@openai/codex' || platform.version !== `${codex.version}-linux-x64`
    || platform.tarball_url !== `https://registry.npmjs.org/@openai/codex/-/codex-${platform.version}.tgz`
    || !/^[a-f0-9]{64}$/.test(node.archive_sha256 ?? '') || !/^[a-f0-9]{64}$/.test(platform.tarball_sha256 ?? '')
    || !/^sha512-[A-Za-z0-9+/]+=*$/.test(platform.npm_integrity ?? '')) {
    throw new Error('Invalid resolved Windows bootstrap archive identity');
  }
  const optionalById = id => (resolved.dependencies ?? []).find(entry => entry.dependency_id === id);
  const validateHttpsArchive = (entry, label) => {
    if (!entry) return undefined;
    if (!/^\d+\.\d+\.\d+$/.test(entry.version ?? '')
      || !/^https:\/\/\S+$/.test(entry.archive_url ?? '')
      || !/^[a-f0-9]{64}$/i.test(entry.archive_sha256 ?? '')) {
      throw new Error(`Invalid resolved Windows bootstrap archive identity for ${label}`);
    }
    return {
      id: entry.dependency_id,
      version: entry.version,
      url: entry.archive_url,
      sha256: entry.archive_sha256.toLowerCase(),
    };
  };
  const agyEntry = policy.agy?.dependency_id ? validateHttpsArchive(optionalById(policy.agy.dependency_id), policy.agy.dependency_id) : undefined;
  const l0Tools = Array.isArray(policy.l0_tools)
    ? policy.l0_tools
        .map(spec => spec?.dependency_id ? validateHttpsArchive(optionalById(spec.dependency_id), spec.dependency_id) : undefined)
        .filter(Boolean)
    : [];
  return {
    node: { version: node.version, url: node.archive_url, sha256: node.archive_sha256 },
    codex: { version: codex.version, url: platform.tarball_url, sha256: platform.tarball_sha256, integrity: platform.npm_integrity },
    ...(agyEntry ? { agy: agyEntry } : {}),
    ...(l0Tools.length > 0 ? { l0_tools: l0Tools } : {}),
  };
}

function prepareBootstrapRuntime(staging, appRoot, frameworkRef) {
  if (!appRoot || !/^[0-9a-f]{40}$/.test(frameworkRef ?? '')) throw new Error('Windows bootstrap requires frozen App pins and Framework ref');
  const policy = JSON.parse(fs.readFileSync(path.join(appRoot, 'contracts/app-windows-bootstrap-pins.json'), 'utf8'));
  const qualification = JSON.parse(fs.readFileSync(path.join(appRoot, 'contracts/app-release-qualification-input-manifest.json'), 'utf8'));
  if (!process.env.OPL_WINDOWS_BOOTSTRAP_RESOLUTION) throw new Error('Windows bootstrap requires OPL_WINDOWS_BOOTSTRAP_RESOLUTION');
  const pins = resolveWindowsBootstrapPins(policy, qualification, JSON.parse(fs.readFileSync(process.env.OPL_WINDOWS_BOOTSTRAP_RESOLUTION, 'utf8')));
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-bootstrap-'));
  const run = (command, args, options = {}) => {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 180_000, ...options });
    if (result.status !== 0) throw new Error(`Windows bootstrap ${command} failed: ${result.stderr || result.error?.message || result.status}`);
    return result.stdout.trim();
  };
  try {
    const fullSeedArchive = process.env.OPL_WINDOWS_FULL_SEED_ARCHIVE?.trim();
    const fullSeedManifest = process.env.OPL_WINDOWS_FULL_SEED_MANIFEST?.trim();
    const hasFullSeed = Boolean(fullSeedArchive && fullSeedManifest && fs.existsSync(fullSeedArchive) && fs.existsSync(fullSeedManifest));
    const parsedFullSeed = hasFullSeed ? JSON.parse(fs.readFileSync(fullSeedManifest, 'utf8')) : null;
    const fullSeedNodeVersionRaw = parsedFullSeed?.components?.node?.version;
    const fullSeedHasNode = Boolean(
      hasFullSeed
      && typeof fullSeedNodeVersionRaw === 'string'
      && /^v?\d+\.\d+\.\d+$/.test(fullSeedNodeVersionRaw.trim()),
    );
    const fullSeedHasCodex = Boolean(
      parsedFullSeed?.codex_offline_seed?.schema === 'opl_full_codex_offline_seed.v1'
      && parsedFullSeed?.codex_offline_seed?.archives?.platform?.path
      && parsedFullSeed?.codex_offline_seed?.archives?.platform?.sha256,
    );
    const hasPigz = spawnSync('sh', ['-c', 'command -v pigz >/dev/null 2>&1']).status === 0;
    const hasZstd = spawnSync('sh', ['-c', 'command -v zstd >/dev/null 2>&1']).status === 0;
    const packGzipRuntimeDir = (sourceDir, archiveFile) => {
      const topEntries = fs.readdirSync(sourceDir).sort((a, b) => a.localeCompare(b));
      const tarArgs = hasPigz
        ? ['-I', 'pigz -6', '-cf', archiveFile, ...topEntries]
        : ['-czf', archiveFile, ...topEntries];
      const archive = spawnSync('tar', tarArgs, {
        cwd: sourceDir,
        encoding: 'utf8',
        env: { ...process.env, COPYFILE_DISABLE: '1', ...(hasPigz ? {} : { GZIP: '-9' }) }
      });
      if (archive.status !== 0) throw new Error(`Windows bootstrap runtime archive failed: ${archive.stderr || archive.error?.message}`);
    };
    const packZstdRuntimeDir = (sourceDir, archiveFile) => {
      const topEntries = fs.readdirSync(sourceDir).sort((a, b) => a.localeCompare(b));
      if (hasZstd) {
        const archive = spawnSync('tar', ['-I', 'zstd -q -19 --long=27 -T0', '-cf', archiveFile, ...topEntries], {
          cwd: sourceDir,
          encoding: 'utf8',
          env: { ...process.env, COPYFILE_DISABLE: '1' }
        });
        if (archive.status !== 0) throw new Error(`Windows bootstrap Zstd archive failed: ${archive.stderr || archive.error?.message}`);
        return;
      }
      const rawTar = `${archiveFile}.tmp.tar`;
      try {
        const archive = spawnSync('tar', ['-cf', rawTar, ...topEntries], {
          cwd: sourceDir,
          encoding: 'utf8',
          env: { ...process.env, COPYFILE_DISABLE: '1' }
        });
        if (archive.status !== 0) throw new Error(`Windows bootstrap tar failed: ${archive.stderr || archive.error?.message}`);
        const compressed = zlib.zstdCompressSync(fs.readFileSync(rawTar), {
          params: {
            [zlib.constants.ZSTD_c_compressionLevel]: 19,
            [zlib.constants.ZSTD_c_enableLongDistanceMatching]: 1,
            [zlib.constants.ZSTD_c_windowLog]: 27,
          },
        });
        fs.writeFileSync(archiveFile, compressed);
      } finally {
        fs.rmSync(rawTar, { force: true });
      }
    };
    let nodeMeta;
    if (fullSeedHasNode) {
      nodeMeta = {
        root: 'runtime/node',
        source: 'full_seed',
        version: fullSeedNodeVersionRaw.trim().replace(/^v/, ''),
      };
    } else {
      for (const kind of ['node']) {
        const pin = pins[kind];
        const archive = path.join(temporary, `${kind}.tgz`);
        run('curl', ['--fail', '--location', '--silent', '--show-error', '--output', archive, pin.url]);
        const bytes = fs.readFileSync(archive);
        if (sha256(bytes) !== pin.sha256) throw new Error('Windows bootstrap archive SHA-256 mismatch');
        const extracted = path.join(temporary, kind);
        fs.mkdirSync(extracted);
        const entries = run('tar', ['-tzf', archive]).split('\n');
        if (entries.some(name => name.startsWith('/') || name.split('/').includes('..'))) throw new Error('Windows bootstrap archive path escapes extraction');
        run('tar', ['-xzf', archive, '--strip-components=1', '-C', extracted]);
        const destination = path.join(staging, 'runtime', kind);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        copyMaterializedTree(extracted, destination, fs.realpathSync(extracted));
      }
      const nodeRoot = path.join(staging, 'runtime/node');
      for (const relPrune of ['include', 'share', 'lib/node_modules/npm/docs', 'lib/node_modules/npm/man', 'lib/node_modules/npm/tap-snapshots']) {
        fs.rmSync(path.join(nodeRoot, relPrune), { recursive: true, force: true });
      }
      writeNodeCommandWrappers(nodeRoot);
      if (run(path.join(nodeRoot, 'bin/node'), ['--version']) !== `v${pins.node.version}`) throw new Error('Pinned guest Node version mismatch');
      run(path.join(nodeRoot, 'bin/npm'), ['--version']);
      packGzipRuntimeDir(nodeRoot, path.join(staging, 'runtime/node.tar.gz'));
      nodeMeta = { root: 'runtime/node', archive: 'runtime/node.tar.gz', version: pins.node.version };
    }
    const codexPath = 'runtime/codex/vendor/x86_64-unknown-linux-musl/bin/codex';
    let codexMeta;
    if (fullSeedHasCodex) {
      codexMeta = {
        path: codexPath,
        source: 'full_seed',
        version: parsedFullSeed.codex_offline_seed.version,
      };
    } else {
      const pin = pins.codex;
      const archive = path.join(temporary, 'codex.tgz');
      run('curl', ['--fail', '--location', '--silent', '--show-error', '--output', archive, pin.url]);
      const bytes = fs.readFileSync(archive);
      if (sha256(bytes) !== pin.sha256) throw new Error('Windows bootstrap archive SHA-256 mismatch');
      const digest = 'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64');
      if (digest !== pin.integrity) throw new Error('Windows bootstrap archive digest mismatch');
      const extracted = path.join(temporary, 'codex');
      fs.mkdirSync(extracted);
      const entries = run('tar', ['-tzf', archive]).split('\n');
      if (entries.some(name => name.startsWith('/') || name.split('/').includes('..'))) throw new Error('Windows bootstrap archive path escapes extraction');
      run('tar', ['-xzf', archive, '--strip-components=1', '-C', extracted]);
      const destination = path.join(staging, 'runtime/codex');
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      copyMaterializedTree(extracted, destination, fs.realpathSync(extracted));
      const codexEntry = path.join(staging, codexPath);
      if (!run(codexEntry, ['--version']).includes(pins.codex.version)) throw new Error('Pinned guest Codex version mismatch');
      packZstdRuntimeDir(path.join(staging, 'runtime/codex'), path.join(staging, 'runtime/codex.tar.zst'));
      codexMeta = { path: codexPath, archive: 'runtime/codex.tar.zst', version: pins.codex.version };
    }
    let agyMeta;
    if (pins.agy && !hasFullSeed) {
      const agyArchive = path.join(temporary, 'agy-cli.tar.gz');
      run('curl', ['--fail', '--location', '--silent', '--show-error', '--output', agyArchive, pins.agy.url]);
      if (sha256(fs.readFileSync(agyArchive)) !== pins.agy.sha256) throw new Error('Windows bootstrap AGY archive SHA-256 mismatch');
      const agyUnpack = path.join(temporary, 'agy-unpack');
      fs.mkdirSync(agyUnpack, { recursive: true });
      run('tar', ['-xzf', agyArchive, '-C', agyUnpack, 'antigravity']);
      const agyDir = path.join(staging, 'runtime/agy/bin');
      fs.mkdirSync(agyDir, { recursive: true });
      const agyTarget = path.join(agyDir, 'agy');
      fs.copyFileSync(path.join(agyUnpack, 'antigravity'), agyTarget);
      fs.chmodSync(agyTarget, 0o755);
      if (!run(agyTarget, ['--version']).includes(pins.agy.version)) throw new Error('Pinned guest AGY version mismatch');
      packZstdRuntimeDir(path.join(staging, 'runtime/agy'), path.join(staging, 'runtime/agy.tar.zst'));
      agyMeta = { path: 'runtime/agy/bin/agy', archive: 'runtime/agy.tar.zst', version: pins.agy.version };
    }
    let l0ToolsMeta;
    if (Array.isArray(pins.l0_tools) && pins.l0_tools.length > 0 && !hasFullSeed) {
      const l0Root = path.join(staging, 'runtime/l0-tools');
      const l0Bin = path.join(l0Root, 'bin');
      fs.mkdirSync(l0Bin, { recursive: true });
      const findFileNamed = (dir, targetName) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if ((entry.isFile() || entry.isSymbolicLink()) && entry.name === targetName) return full;
          if (entry.isDirectory()) {
            const nested = findFileNamed(full, targetName);
            if (nested) return nested;
          }
        }
        return null;
      };
      const materializedTools = [];
      for (const tool of pins.l0_tools) {
        const dlFile = path.join(temporary, `l0-${tool.id}`);
        run('curl', ['--fail', '--location', '--silent', '--show-error', '--output', dlFile, tool.url]);
        if (sha256(fs.readFileSync(dlFile)) !== tool.sha256) throw new Error(`Windows bootstrap L0 ${tool.id} SHA-256 mismatch`);
        if (/\.(?:tar\.gz|tgz)$/.test(tool.url)) {
          const unpackDir = path.join(temporary, `l0-unpack-${tool.id}`);
          fs.mkdirSync(unpackDir, { recursive: true });
          run('tar', ['-xzf', dlFile, '-C', unpackDir]);
          if (tool.id === 'xberg') {
            const xbEntry = findFileNamed(unpackDir, 'xberg');
            if (!xbEntry) throw new Error('Windows bootstrap xberg archive missing xberg binary');
            const xbDir = path.dirname(fs.realpathSync(xbEntry));
            const xbDest = path.join(l0Root, 'xberg');
            copyMaterializedTree(xbDir, xbDest, xbDir);
            fs.chmodSync(path.join(xbDest, 'xberg'), 0o755);
            if (fs.existsSync(path.join(xbDest, 'xberg.bin'))) fs.chmodSync(path.join(xbDest, 'xberg.bin'), 0o755);
            fs.writeFileSync(path.join(l0Bin, 'xberg'), '#!/bin/sh\nROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$ROOT/xberg/xberg" "$@"\n', { mode: 0o755 });
          } else {
            const binEntry = findFileNamed(unpackDir, tool.id);
            if (!binEntry) throw new Error(`Windows bootstrap L0 archive missing ${tool.id}`);
            const dst = path.join(l0Bin, tool.id);
            fs.copyFileSync(fs.realpathSync(binEntry), dst);
            fs.chmodSync(dst, 0o755);
            if (tool.id === 'uv') {
              const uvxEntry = findFileNamed(unpackDir, 'uvx');
              if (uvxEntry) {
                fs.copyFileSync(fs.realpathSync(uvxEntry), path.join(l0Bin, 'uvx'));
                fs.chmodSync(path.join(l0Bin, 'uvx'), 0o755);
              }
            }
          }
        } else {
          const dst = path.join(l0Bin, tool.id);
          fs.copyFileSync(dlFile, dst);
          fs.chmodSync(dst, 0o755);
        }
        materializedTools.push({ id: tool.id, version: tool.version });
      }
      packZstdRuntimeDir(l0Root, path.join(staging, 'runtime/l0-tools.tar.zst'));
      l0ToolsMeta = { archive: 'runtime/l0-tools.tar.zst', tools: materializedTools };
    }
    const materialize = run(process.execPath, ['--experimental-strip-types', path.join(appRoot, 'scripts/prepare-standard-release-payload.ts'), 'studio',
      '--target-root', temporary, '--framework-ref', frameworkRef], { cwd: appRoot });
    if (!materialize) throw new Error('Frozen Framework installer materialization returned no identity');
    fs.mkdirSync(path.join(staging, 'runtime'), { recursive: true });
    fs.copyFileSync(path.join(temporary, 'resources/opl-framework-bootstrap/opl-install.sh'), path.join(staging, 'runtime/opl-install.sh'));
    fs.mkdirSync(path.join(staging, 'resources'), { recursive: true });
    fs.cpSync(path.join(temporary, 'resources/opl-official-profile'), path.join(staging, 'resources/opl-official-profile'), { recursive: true });

    let wslBaseMeta;
    const baseArchiveSrc = process.env.OPL_WINDOWS_WSL_BASE_ARCHIVE?.trim();
    const baseManifestSrc = process.env.OPL_WINDOWS_WSL_BASE_MANIFEST?.trim();
    const embedBase = process.env.OPL_WINDOWS_WSL_BASE_EMBED === '1';
    if (baseManifestSrc && fs.existsSync(baseManifestSrc)) {
      const baseManifest = JSON.parse(fs.readFileSync(baseManifestSrc, 'utf8'));
      const baseUrls = (process.env.OPL_WINDOWS_WSL_BASE_URLS ?? '')
        .split(',')
        .map(v => v.trim())
        .filter(Boolean);
      if (embedBase && baseArchiveSrc && fs.existsSync(baseArchiveSrc)) {
        const dstBase = path.join(staging, 'runtime/opl-wsl-base-x64.tar.zst');
        fs.copyFileSync(baseArchiveSrc, dstBase);
        wslBaseMeta = {
          schema: 'opl_windows_wsl_base.v1',
          path: 'runtime/opl-wsl-base-x64.tar.zst',
          sha256: baseManifest.sha256,
          size_bytes: baseManifest.size_bytes,
        };
      } else if ((baseUrls.length > 0 || Array.isArray(baseManifest.urls)) && /^[0-9a-f]{64}$/i.test(baseManifest.sha256 ?? '') && Number.isSafeInteger(baseManifest.size_bytes) && baseManifest.size_bytes > 0) {
        wslBaseMeta = {
          schema: 'opl_windows_wsl_base.v1',
          urls: baseUrls.length > 0 ? baseUrls : baseManifest.urls,
          sha256: baseManifest.sha256.toLowerCase(),
          size_bytes: baseManifest.size_bytes,
        };
      }
    }

    let fullSeedMeta;
    if (hasFullSeed) {
      fs.mkdirSync(path.join(staging, 'full-runtime/manifest'), { recursive: true });
      fs.copyFileSync(fullSeedArchive, path.join(staging, 'full-runtime/opl-offline-seed.tar.zst'));
      fs.copyFileSync(fullSeedManifest, path.join(staging, 'full-runtime/manifest/full-package-manifest.json'));
      const parsedFull = JSON.parse(fs.readFileSync(fullSeedManifest, 'utf8'));
      fullSeedMeta = {
        schema: 'opl_full_offline_seed.v1',
        version: parsedFull.version ?? null,
        archive: 'full-runtime/opl-offline-seed.tar.zst',
        manifest: 'full-runtime/manifest/full-package-manifest.json',
      };
    }

    return {
      node: nodeMeta,
      codex: codexMeta,
      ...(agyMeta ? { agy: agyMeta } : {}),
      ...(l0ToolsMeta ? { l0_tools: l0ToolsMeta } : {}),
      framework_ref: frameworkRef,
      framework_installer: 'runtime/opl-install.sh',
      ...(wslBaseMeta ? { wsl_base: wslBaseMeta } : {}),
      ...(fullSeedMeta ? { full_seed: fullSeedMeta } : {}),
    };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

const GUEST_HOST_SCHEMA = 'opl_studio_windows_guest_host.v2';
const V2_REQUIRED_COMMON_NTFS_FILES = [
  'package-lock.json',
  'runtime/opl-install.sh',
  'desktop/windows-bootstrap.sh',
  'desktop/windows-guest-stage.mjs',
  'desktop/windows-guest-inspect.mjs',
  'desktop/windows-framework-install.mjs',
  'packages/host-kit/official-profile.mjs',
  'resources/opl-official-profile/manifest.json',
  'resources/opl-official-profile/app-product-profile.json',
  'resources/opl-official-profile/official-profile-package-apply.ts',
];
const V2_REQUIRED_ARCHIVE_FILES = [
  'package.json',
  'package-lock.json',
  'desktop/windows-guest-host.mjs',
  'desktop/windows-guest-rpc.mjs',
  'desktop/guest-host-core.mjs',
  'desktop/node-host-runtime.mjs',
  'desktop/node-host-policy.json',
  'desktop/windows-runtime.mjs',
  'packages/host-kit/official-profile.mjs',
  'node_modules/@gaofeng21cn/opl-mcp-apps/lib/index.mjs',
  'node_modules/@gaofeng21cn/opl-host-core/lib/index.mjs',
  'node_modules/@deepseek-ai/cordis/package.json',
];

function assertValidInventoryEntries(entries, message) {
  if (!Array.isArray(entries) || entries.length === 0 || !entries.every(entry => typeof entry?.path === 'string'
    && !entry.path.startsWith('/') && !entry.path.split('/').some(part => !part || part === '.' || part === '..')
    && !/[\r\n\0]/.test(entry.path) && /^[0-9a-f]{64}$/.test(entry.sha256 ?? ''))) {
    throw new Error(message);
  }
}

export function validateWslHostPayload(directory, expectedShellRef) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.schema !== GUEST_HOST_SCHEMA || manifest.platform !== 'linux'
    || manifest.arch !== 'x64' || manifest.entry !== 'desktop/windows-guest-host.mjs'
    || !/^[0-9a-f]{40}$/.test(manifest.shell_ref)
    || (expectedShellRef && manifest.shell_ref !== expectedShellRef)) {
    throw new Error('Windows guest Host payload identity mismatch');
  }
  const bootstrap = manifest.bootstrap;
  const nodeFromFullSeed = Boolean(bootstrap?.full_seed && bootstrap?.node?.source === 'full_seed');
  const codexFromFullSeed = Boolean(bootstrap?.full_seed && bootstrap?.codex?.source === 'full_seed');
  const validCodexArchive = bootstrap?.codex?.archive === 'runtime/codex.tar.zst'
    || bootstrap?.codex?.archive === 'runtime/codex.tar.gz';
  if (bootstrap?.node?.root !== 'runtime/node' || !/^\d+\.\d+\.\d+$/.test(bootstrap?.node?.version ?? '')
    || bootstrap?.codex?.path !== 'runtime/codex/vendor/x86_64-unknown-linux-musl/bin/codex'
    || !/^\d+\.\d+\.\d+$/.test(bootstrap?.codex?.version ?? '')
    || !/^[0-9a-f]{40}$/.test(bootstrap?.framework_ref ?? '') || bootstrap?.framework_installer !== 'runtime/opl-install.sh'
    || (!nodeFromFullSeed && bootstrap?.node?.archive !== 'runtime/node.tar.gz')
    || (!codexFromFullSeed && !validCodexArchive)) {
    throw new Error('Windows guest Host first-install bootstrap identity is missing');
  }
  if (fs.existsSync(path.join(directory, 'node_modules'))) {
    throw new Error('Windows guest Host v2 payload must not ship unpacked node_modules on NTFS');
  }
  const guestHostArchive = fs.existsSync(path.join(directory, 'guest-host.tar.zst'))
    ? 'guest-host.tar.zst'
    : (fs.existsSync(path.join(directory, 'guest-host.tar.gz')) ? 'guest-host.tar.gz' : null);
  if (!guestHostArchive || !fs.statSync(path.join(directory, guestHostArchive)).isFile()) {
    throw new Error('Missing Windows guest Host payload: guest-host.tar.zst');
  }
  for (const relative of V2_REQUIRED_COMMON_NTFS_FILES) {
    if (!fs.statSync(path.join(directory, relative)).isFile()) throw new Error(`Missing Windows guest Host payload: ${relative}`);
  }
  if (nodeFromFullSeed) {
    for (const fullSeedFile of ['full-runtime/opl-offline-seed.tar.zst', 'full-runtime/manifest/full-package-manifest.json']) {
      if (!fs.statSync(path.join(directory, fullSeedFile)).isFile()) {
        throw new Error(`Missing Windows guest Host Full seed payload: ${fullSeedFile}`);
      }
    }
  } else if (!fs.statSync(path.join(directory, 'runtime/node.tar.gz')).isFile()) {
    throw new Error('Missing Windows guest Host payload: runtime/node.tar.gz');
  }
  if (!codexFromFullSeed && !fs.statSync(path.join(directory, bootstrap.codex.archive)).isFile()) {
    throw new Error(`Missing Windows guest Host payload: ${bootstrap.codex.archive}`);
  }
  assertValidInventoryEntries(manifest.archive_files, 'Windows guest Host v2 archive inventory is invalid');
  const archivedPaths = new Set(manifest.archive_files.map(entry => entry.path));
  for (const relative of V2_REQUIRED_ARCHIVE_FILES) {
    if (!archivedPaths.has(relative)) throw new Error(`Missing archived Windows guest Host payload entry: ${relative}`);
  }
  if (sha256(fs.readFileSync(path.join(directory, 'package-lock.json'))) !== manifest.package_lock_sha256) {
    throw new Error('Windows guest Host dependency lock digest mismatch');
  }
  if (!Array.isArray(manifest.files) || JSON.stringify(manifest.files) !== JSON.stringify(payloadFiles(directory))) {
    throw new Error('Windows guest Host payload file inventory or digest mismatch');
  }
  return manifest;
}

// v2 payloads ship only verified archives and compact bootstrap scripts
// without unpacked node_modules so NSIS extraction stays fast.
export function assertPackagedWslHostPayloadBytes(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.schema !== GUEST_HOST_SCHEMA || manifest.platform !== 'linux'
    || manifest.arch !== 'x64' || manifest.entry !== 'desktop/windows-guest-host.mjs'
    || !/^[0-9a-f]{40}$/.test(manifest.shell_ref) || !/^[0-9a-f]{64}$/.test(manifest.package_lock_sha256)) {
    throw new Error('Packaged Windows guest Host manifest is invalid');
  }
  assertValidInventoryEntries(manifest.archive_files, 'Packaged Windows guest Host v2 archive inventory is missing');
  const lockDigest = sha256(fs.readFileSync(path.join(directory, 'package-lock.json')));
  if (lockDigest !== manifest.package_lock_sha256) {
    throw new Error('Packaged Windows guest Host dependency lock digest mismatch');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('Packaged Windows guest Host payload inventory is missing');
  }
  const actual = payloadFiles(directory);
  const declaredByPath = new Map(manifest.files.map(entry => [entry.path, entry.sha256]));
  const actualByPath = new Map(actual.map(entry => [entry.path, entry.sha256]));
  const missing = manifest.files.filter(entry => !actualByPath.has(entry.path));
  const extra = actual.filter(entry => !declaredByPath.has(entry.path));
  const changed = actual.filter(entry => declaredByPath.has(entry.path) && declaredByPath.get(entry.path) !== entry.sha256);
  if (missing.length > 0 || extra.length > 0 || changed.length > 0
    || JSON.stringify(manifest.files) !== JSON.stringify(actual)) {
    const detail = [
      missing.length > 0 ? `missing ${missing.length} (e.g. ${missing.slice(0, 3).map(entry => entry.path).join(', ')})` : null,
      extra.length > 0 ? `extra ${extra.length} (e.g. ${extra.slice(0, 3).map(entry => entry.path).join(', ')})` : null,
      changed.length > 0 ? `changed ${changed.length} (e.g. ${changed.slice(0, 3).map(entry => entry.path).join(', ')})` : null
    ].filter(Boolean).join('; ');
    throw new Error(`Packaged Windows guest Host payload bytes differ from the packaged manifest${detail ? `: ${detail}` : ''}`);
  }
  return {
    schema: 'opl_studio_windows_guest_host_payload_qualification.v1',
    status: 'passed',
    stage: 'post_pack',
    subject: 'packaged_windows_guest_host_payload',
    payload_root_relative: 'resources/opl-wsl-host',
    manifest_schema: manifest.schema,
    shell_ref: manifest.shell_ref,
    node_version: manifest.node_version,
    framework_ref: manifest.bootstrap.framework_ref,
    manifest_sha256: sha256(fs.readFileSync(path.join(directory, 'manifest.json'))),
    package_lock_sha256: lockDigest,
    declared_file_count: manifest.files.length,
    actual_file_count: actual.length,
    archived_file_count: manifest.archive_files.length,
    missing_file_count: 0,
    extra_file_count: 0,
    changed_file_count: 0,
    symlink_count: 0
  };
}

export function isExcludedFromGuestHostArchive(relativePath) {
  return relativePath.startsWith('runtime/') || relativePath.startsWith('full-runtime/');
}

export function prepareWslHostPayload({ root = repositoryRoot, shellRef, appRoot = process.env.OPL_APP_REPO_ROOT,
  frameworkRef = process.env.OPL_STANDARD_PAYLOAD_FRAMEWORK_REF, output = path.join(root, 'resources/opl-wsl-host') } = {}) {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Windows guest Host dependencies must be built and executed on Linux x64');
  if (!/^[0-9a-f]{40}$/.test(shellRef ?? '')) throw new Error('An exact Studio shell ref is required');
  const actual = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (actual.status !== 0 || actual.stdout.trim() !== shellRef) throw new Error('Windows guest Host source ref mismatch');
  if (fs.existsSync(output)) throw new Error('Windows guest Host output already exists');
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-wsl-host-build-'));
  try {
    buildDshPlugins(process.env.OPL_DSH_REGISTRY_PLUGINS === '1' ? ['opl-superagent-engine'] : undefined);
    const bootstrap = prepareBootstrapRuntime(staging, appRoot, frameworkRef);
    for (const relative of ['package.json', 'package-lock.json', 'plugins', 'src/host', 'packages', 'desktop/windows-guest-host.mjs', 'desktop/windows-guest-rpc.mjs', 'desktop/guest-host-core.mjs', 'desktop/node-host-runtime.mjs', 'desktop/node-host-policy.json', 'desktop/windows-guest-stage.mjs', 'desktop/windows-runtime.mjs', 'desktop/windows-bootstrap.sh', 'desktop/windows-framework-install.mjs', 'desktop/windows-guest-inspect.mjs']) {
      const destination = path.join(staging, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.cpSync(path.join(root, relative), destination, { recursive: true, dereference: true,
        filter: source => !source.split(path.sep).includes('node_modules') && !source.endsWith('.test.mjs') });
    }
    const install = spawnSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: staging, stdio: 'inherit', env: process.env,
    });
    if (install.status !== 0) throw new Error(`Windows guest Host production dependencies failed: ${install.error?.message ?? install.status}`);
    pruneHeadlessNodeModules(path.join(staging, 'node_modules'), { platform: 'linux' });
    // Materialize into an isolated tree so symlinks become regular files before smoke & archiving.
    const materialized = path.join(os.tmpdir(), `opl-wsl-host-mat-${process.pid}-${Date.now()}`);
    try {
      copyMaterializedTree(staging, materialized, fs.realpathSync(staging));
      const smoke = spawnSync(process.execPath, ['src/host/packaged-host-smoke.mjs'], {
        cwd: materialized, encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
      });
      if (smoke.status !== 0 || !smoke.stdout.includes('OPL_PACKAGED_HOST_READY')) {
        throw new Error(`Linux guest Host smoke failed: ${smoke.stderr || smoke.error?.message || smoke.status}`);
      }
      const archiveEntries = payloadFiles(materialized).filter(item => !isExcludedFromGuestHostArchive(item.path));
      const list = path.join(staging, 'guest-host-files');
      fs.writeFileSync(list, archiveEntries.map(item => item.path).join('\0') + '\0');
      fs.mkdirSync(output, { recursive: true });
      const hasZstd = spawnSync('sh', ['-c', 'command -v zstd >/dev/null 2>&1']).status === 0;
      const guestHostOut = path.join(output, 'guest-host.tar.zst');
      if (hasZstd) {
        const archive = spawnSync('tar', ['-I', 'zstd -q -19 --long=27 -T0', '-cf', guestHostOut, '--null', '-T', list], {
          cwd: materialized,
          encoding: 'utf8',
          env: { ...process.env, COPYFILE_DISABLE: '1' }
        });
        if (archive.status !== 0) throw new Error(`Windows guest Host archive failed: ${archive.stderr || archive.error?.message}`);
      } else {
        const rawTar = `${guestHostOut}.tmp.tar`;
        try {
          const archive = spawnSync('tar', ['-cf', rawTar, '--null', '-T', list], {
            cwd: materialized,
            encoding: 'utf8',
            env: { ...process.env, COPYFILE_DISABLE: '1' }
          });
          if (archive.status !== 0) throw new Error(`Windows guest Host tar failed: ${archive.stderr || archive.error?.message}`);
          fs.writeFileSync(guestHostOut, zlib.zstdCompressSync(fs.readFileSync(rawTar), {
            params: {
              [zlib.constants.ZSTD_c_compressionLevel]: 19,
              [zlib.constants.ZSTD_c_enableLongDistanceMatching]: 1,
              [zlib.constants.ZSTD_c_windowLog]: 27,
            },
          }));
        } finally {
          fs.rmSync(rawTar, { force: true });
        }
      }
      const optionalNtfsArchives = [
        'runtime/node.tar.gz',
        'runtime/codex.tar.zst',
        'runtime/codex.tar.gz',
        'runtime/agy.tar.zst',
        'runtime/agy.tar.gz',
        'runtime/l0-tools.tar.zst',
        'runtime/l0-tools.tar.gz',
        'runtime/opl-wsl-base-x64.tar.zst',
      ].filter(rel => fs.existsSync(path.join(materialized, rel)));
      const ntfsSources = [
        'package-lock.json',
        ...optionalNtfsArchives,
        'runtime/opl-install.sh',
        ...(fs.existsSync(path.join(materialized, 'full-runtime/opl-offline-seed.tar.zst'))
          ? ['full-runtime/opl-offline-seed.tar.zst', 'full-runtime/manifest/full-package-manifest.json']
          : []),
        'desktop/windows-bootstrap.sh',
        'desktop/windows-guest-stage.mjs',
        'desktop/windows-guest-inspect.mjs',
        'desktop/windows-framework-install.mjs',
        'packages/host-kit/official-profile.mjs',
        'resources/opl-official-profile/manifest.json',
        'resources/opl-official-profile/app-product-profile.json',
        'resources/opl-official-profile/official-profile-package-apply.ts',
      ];
      for (const relative of ntfsSources) {
        const srcPath = path.join(materialized, relative);
        const dstPath = path.join(output, relative);
        fs.mkdirSync(path.dirname(dstPath), { recursive: true });
        fs.copyFileSync(srcPath, dstPath);
        fs.chmodSync(dstPath, fs.statSync(srcPath).mode);
      }
      fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({
        schema: 'opl_studio_windows_guest_host.v2', platform: 'linux', arch: 'x64',
        entry: 'desktop/windows-guest-host.mjs', shell_ref: shellRef,
        node_version: process.version, package_lock_sha256: sha256(fs.readFileSync(path.join(output, 'package-lock.json'))),
        production_dependencies: true, linux_host_smoke: 'passed',
        bootstrap,
        files: payloadFiles(output),
        archive_files: archiveEntries,
      }, null, 2) + '\n');
      return validateWslHostPayload(output, shellRef);
    } finally {
      fs.rmSync(materialized, { recursive: true, force: true });
    }
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--validate-packaged' || process.argv[2] === '--validate') {
    process.stdout.write(JSON.stringify(validateWslHostPayload(path.resolve(process.argv[3]), process.env.OPL_SHELL_SOURCE_REF)) + '\n');
  } else {
    process.stdout.write(JSON.stringify(prepareWslHostPayload({ shellRef: process.env.OPL_SHELL_SOURCE_REF })) + '\n');
  }
}
