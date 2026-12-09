import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { walkAsync } from '@electron/osx-sign';
import asar from '@electron/asar';
import {
  embedLinuxFullRuntimeResources,
  verifyPackagedWindowsAsar,
} from '../../scripts/desktop/write-app-update-config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readConfig(name) {
  return parse(fs.readFileSync(path.join(root, name), 'utf8'));
}

test('desktop carriers prune non-runtime dependency material without dropping Host runtime files', () => {
  for (const name of ['electron-builder.yml', 'electron-builder.stable.yml']) {
    const config = readConfig(name);
    const unpack = config.asarUnpack ?? [];
    const files = config.files ?? [];
    assert.ok(unpack.includes('node_modules/**/*'), `${name} keeps the unpacked Host dependency graph`);
    assert.ok(files.includes('!node_modules/**/*.map'), `${name} prunes source maps`);
    assert.ok(files.includes('!node_modules/**/*.ts'), `${name} prunes TypeScript sources`);
    assert.ok(files.includes('!node_modules/**/*.tsx'), `${name} prunes TSX sources`);
    assert.ok(
      files.some(entry => String(entry).includes('{test,tests,__tests__')),
      `${name} prunes package test material`,
    );
    assert.ok(unpack.includes('packages/host-kit/**/*.mjs'), `${name} unpacks nested host-kit modules`);
    assert.ok(files.includes('packages/host-kit/**/*.mjs'), `${name} bundles nested host-kit modules`);
    assert.ok(files.includes('package.json'), `${name} keeps the carrier root manifest`);
  }
});

test('macOS signing skips binary resource data while retaining native signing candidates', async context => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-signing-resources-'));
  context.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const app = path.join(temp, 'One Person Lab.app');
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources', 'app.asar.unpacked', 'node_modules');
  const framework = path.join(contents, 'Frameworks', 'Electron Framework.framework', 'Versions', 'A');
  const frameworkRoot = path.join(contents, 'Frameworks', 'Electron Framework.framework');
  const write = (filename, bytes) => {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, bytes);
    return filename;
  };
  const data = [
    write(path.join(resources, 'katex/dist/fonts/KaTeX_AMS-Regular.ttf'), fs.readFileSync(path.join(root, 'node_modules/katex/dist/fonts/KaTeX_AMS-Regular.ttf'))),
    write(path.join(resources, 'pdfjs-dist/cmaps/78-EUC-H.bcmap'), fs.readFileSync(path.join(root, 'node_modules/pdfjs-dist/cmaps/78-EUC-H.bcmap'))),
    write(path.join(framework, 'Resources/en.lproj/locale.pak'), Buffer.alloc(512)),
    write(path.join(framework, 'Resources/resources.pak'), Buffer.alloc(512)),
    write(path.join(framework, 'Resources/icudtl.dat'), Buffer.alloc(512)),
    write(path.join(framework, 'Resources/v8_context_snapshot.arm64.bin'), Buffer.alloc(512)),
  ];
  fs.symlinkSync('Versions/A/Resources', path.join(frameworkRoot, 'Resources'));
  data.push(write(path.join(frameworkRoot, 'Resources/uk.lproj/locale.pak'), Buffer.alloc(512)));
  const executable = fs.openSync(process.execPath, 'r');
  const nativeBytes = Buffer.alloc(512);
  fs.readSync(executable, nativeBytes);
  fs.closeSync(executable);
  const bundledCuaHelper = write(
    path.join(resources, '@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/1.0.0/DSH Computer Use.app/Contents/MacOS/dsh-cua-native'),
    nativeBytes,
  );
  data.push(bundledCuaHelper);
  const native = [
    write(path.join(contents, 'MacOS/One Person Lab'), nativeBytes),
    write(path.join(framework, 'Electron Framework'), nativeBytes),
    write(path.join(framework, 'Libraries/libEGL.dylib'), nativeBytes),
    write(path.join(resources, '@scope/addon/prebuilds/darwin-arm64/binding.node'), nativeBytes),
    write(path.join(resources, '@scope/addon/lib/helper.so'), nativeBytes),
    write(path.join(resources, 'other/fonts/unrelated.ttf'), nativeBytes),
  ];
  // Exercise the upstream binary detector: these resources really enter its
  // code-sign queue before the carrier's exclusions are applied.
  const candidates = await walkAsync(contents);
  for (const file of [...data, ...native]) assert.ok(candidates.includes(file), file);
  for (const name of ['electron-builder.yml', 'electron-builder.stable.yml']) {
    const config = readConfig(name);
    const ignore = config.mac.signIgnore.map(pattern => new RegExp(pattern));
    const retained = candidates.filter(file => !ignore.some(pattern => pattern.test(file)));
    for (const file of data) assert.ok(!retained.includes(file), `${name}: data ${file}`);
    for (const file of native) assert.ok(retained.includes(file), `${name}: native ${file}`);
    assert.ok(retained.includes(path.join(contents, 'Frameworks', 'Electron Framework.framework')));
    assert.equal(config.mac.hardenedRuntime, true);
    assert.notEqual(config.mac.strictVerify, false);
  }
});

async function createFlushedAsar(srcDir, archivePath, verifyRelPaths) {
  await asar.createPackage(srcDir, archivePath);
  const deadline = Date.now() + 2000;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      asar.uncache(archivePath);
      let allMatch = true;
      for (const relPath of verifyRelPaths) {
        const expected = fs.readFileSync(path.join(srcDir, relPath));
        const actual = asar.extractFile(archivePath, relPath);
        if (Buffer.compare(actual, expected) !== 0) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw lastError ?? new Error(`Timed out waiting for flushed asar archive: ${archivePath}`);
}

test('verifyPackagedWindowsAsar verifies thin Windows app.asar dependency closure when app.asar.unpacked is absent', async context => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-win-asar-verify-'));
  context.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const src = path.join(temp, 'src');
  const resourcesDir = path.join(temp, 'resources');
  fs.mkdirSync(path.join(src, 'desktop'), { recursive: true });
  fs.mkdirSync(path.join(src, 'dist', 'desktop'), { recursive: true });
  fs.writeFileSync(path.join(src, 'desktop', 'main.mjs'), '');
  fs.writeFileSync(path.join(src, 'desktop', 'windows-guest-proxy.mjs'), '');
  fs.writeFileSync(path.join(src, 'dist', 'desktop', 'index.html'), '<html></html>');
  for (const pkg of ['electron-updater', 'semver', '@gaofeng21cn/opl-framework-bridge']) {
    const dir = path.join(src, 'node_modules', ...pkg.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: pkg, version: '1.0.0', main: 'index.js' }));
  }
  fs.mkdirSync(resourcesDir, { recursive: true });
  const commonFiles = [
    'desktop/main.mjs',
    'desktop/windows-guest-proxy.mjs',
    'dist/desktop/index.html',
    'node_modules/electron-updater/package.json',
    'node_modules/@gaofeng21cn/opl-framework-bridge/package.json',
  ];
  await createFlushedAsar(src, path.join(resourcesDir, 'app.asar'), [...commonFiles, 'node_modules/semver/package.json']);
  assert.equal(await verifyPackagedWindowsAsar({ resourcesDir }), 'OPL_WINDOWS_ASAR_VERIFIED');

  const brokenResourcesDir = path.join(temp, 'broken-resources');
  fs.mkdirSync(brokenResourcesDir, { recursive: true });
  fs.rmSync(path.join(src, 'node_modules', 'semver'), { recursive: true, force: true });
  await createFlushedAsar(src, path.join(brokenResourcesDir, 'app.asar'), commonFiles);
  await assert.rejects(() => verifyPackagedWindowsAsar({ resourcesDir: brokenResourcesDir }), /Cannot find module 'semver\/package\.json'/);
});

test('embedLinuxFullRuntimeResources embeds Full offline seed only when OPL_EMBED_FULL_RUNTIME=1 on linux', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'opl-linux-full-embed-'));
  try {
    const projectDir = path.join(temp, 'studio');
    const resourcesDir = path.join(temp, 'out-resources');
    fs.mkdirSync(resourcesDir, { recursive: true });
    assert.deepEqual(
      embedLinuxFullRuntimeResources({ projectDir, resourcesDir, platform: 'linux', env: {} }),
      { embedded: false },
    );
    assert.deepEqual(
      embedLinuxFullRuntimeResources({ projectDir, resourcesDir, platform: 'darwin', env: { OPL_EMBED_FULL_RUNTIME: '1' } }),
      { embedded: false },
    );
    assert.throws(
      () => embedLinuxFullRuntimeResources({ projectDir, resourcesDir, platform: 'linux', env: { OPL_EMBED_FULL_RUNTIME: '1' } }),
      /requires full-package-manifest\.json/,
    );
    const seedSrc = path.join(projectDir, 'resources', 'opl-studio-full-runtime');
    fs.mkdirSync(seedSrc, { recursive: true });
    fs.writeFileSync(path.join(seedSrc, 'full-package-manifest.json'), '{"schema":"opl_full_seed"}\n');
    fs.writeFileSync(path.join(seedSrc, 'opl-offline-seed.tar.zst'), 'seed-bytes');
    const result = embedLinuxFullRuntimeResources({
      projectDir,
      resourcesDir,
      platform: 'linux',
      env: { OPL_EMBED_FULL_RUNTIME: '1' },
    });
    assert.equal(result.embedded, true);
    assert.equal(
      fs.readFileSync(path.join(resourcesDir, 'opl-studio-full-runtime', 'opl-offline-seed.tar.zst'), 'utf8'),
      'seed-bytes',
    );
    assert.equal(
      fs.readFileSync(
        path.join(resourcesDir, 'opl-studio-full-runtime', 'manifest', 'full-package-manifest.json'),
        'utf8',
      ),
      '{"schema":"opl_full_seed"}\n',
    );

    // Also supports canonical nested manifest/full-package-manifest.json input directly.
    fs.rmSync(path.join(seedSrc, 'full-package-manifest.json'));
    fs.mkdirSync(path.join(seedSrc, 'manifest'), { recursive: true });
    fs.writeFileSync(path.join(seedSrc, 'manifest', 'full-package-manifest.json'), '{"schema":"opl_full_seed_nested"}\n');
    const nestedResult = embedLinuxFullRuntimeResources({
      projectDir,
      resourcesDir,
      platform: 'linux',
      env: { OPL_EMBED_FULL_RUNTIME: '1' },
    });
    assert.equal(nestedResult.embedded, true);
    assert.equal(
      fs.readFileSync(
        path.join(resourcesDir, 'opl-studio-full-runtime', 'manifest', 'full-package-manifest.json'),
        'utf8',
      ),
      '{"schema":"opl_full_seed_nested"}\n',
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
