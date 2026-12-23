#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC_REMOVE_PATHS = [
  'pnpm/pnpm', 'pnpm/pn', 'pnpm/pnpx', 'pnpm/pnx',
  'pnpm/pnpm.cmd', 'pnpm/pn.cmd', 'pnpm/pnpx.cmd', 'pnpm/pnx.cmd',
  'pnpm/pnpm.exe', 'pnpm/pn.exe', 'pnpm/pnpx.exe', 'pnpm/pnx.exe',
  '@deepseek-ai/dsh-experimental-inspector',
  '@deepseek-ai/dsh-experimental-liveshare',
  '@deepseek-ai/dsh-win32-process',
  'es-toolkit',
  'react-dom',
  '@deepseek-ai/libreoffice-kit/frame-forwarding',
  'elkjs/lib',
  'cytoscape-fcose/lib',
  'simple-icons/index.js',
  'simple-icons/index.mjs',
  'pdfjs-dist/types',
  'pdfjs-dist/image_decoders',
];

const PREFIX_REMOVE_SCOPES = [
  { scope: '@deepseek-ai', prefixes: ['libreoffice-kit-'] },
  { scope: '', prefixes: ['sherpa-onnx'] },
  { scope: '@napi-rs', prefixes: ['canvas'] },
  { scope: '@typescript', prefixes: ['typescript-'] },
];

const SUBDIR_REMOVE_PACKAGES = [
  'mermaid', 'cytoscape', 'cytoscape-fcose', 'cytoscape-cose-bilkent',
  'cose-base', 'layout-base', 'elkjs', 'simple-icons', 'lucide-react',
  'shiki', 'dagre-d3-es', 'khroma', 'katex', 'pdfjs-dist',
];
const SUBDIR_REMOVE_SCOPES = ['@shikijs', '@fortune-sheet'];
const SUBDIR_REMOVE_NAMES = ['dist', 'build', 'legacy', 'web', 'cmaps', 'standard_fonts', 'wasm', 'icons', 'chunks'];
const PRUNE_FILE_SUFFIXES = ['.map', '.d.ts', '.d.mts', '.d.cts', '.tsbuildinfo'];

function removeMatchingPrefixes(baseDir, prefixes) {
  let removed = 0;
  if (!fs.existsSync(baseDir)) return removed;
  for (const entry of fs.readdirSync(baseDir)) {
    if (prefixes.some((prefix) => entry.startsWith(prefix))) {
      fs.rmSync(path.join(baseDir, entry), { recursive: true, force: true });
      removed += 1;
    }
  }
  return removed;
}

function pruneFilesRecursive(dir) {
  let removed = 0;
  if (!fs.existsSync(dir)) return removed;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        if (!fs.existsSync(fullPath)) {
          fs.rmSync(fullPath, { force: true });
          removed += 1;
        }
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && PRUNE_FILE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) {
        fs.rmSync(fullPath, { force: true });
        removed += 1;
      }
    }
  }
  return removed;
}

export function pruneHeadlessNodeModules(nodeModulesDir, { platform = 'linux' } = {}) {
  const root = path.resolve(nodeModulesDir);
  if (!fs.existsSync(root)) return { removedEntries: 0, removedFiles: 0 };

  let removedEntries = 0;
  for (const rel of STATIC_REMOVE_PATHS) {
    const target = path.join(root, rel);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      removedEntries += 1;
    }
  }
  if (platform === 'linux') {
    const macCua = path.join(root, '@deepseek-ai/dsh-cua-macos');
    if (fs.existsSync(macCua)) {
      fs.rmSync(macCua, { recursive: true, force: true });
      removedEntries += 1;
    }
  }
  for (const { scope, prefixes } of PREFIX_REMOVE_SCOPES) {
    removedEntries += removeMatchingPrefixes(scope ? path.join(root, scope) : root, prefixes);
  }
  const pkgDirs = SUBDIR_REMOVE_PACKAGES.map((pkg) => path.join(root, pkg));
  for (const scope of SUBDIR_REMOVE_SCOPES) {
    const scopeDir = path.join(root, scope);
    if (fs.existsSync(scopeDir)) {
      for (const entry of fs.readdirSync(scopeDir)) {
        pkgDirs.push(path.join(scopeDir, entry));
      }
    }
  }
  for (const pkgDir of pkgDirs) {
    if (!fs.existsSync(pkgDir)) continue;
    for (const sub of SUBDIR_REMOVE_NAMES) {
      const target = path.join(pkgDir, sub);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        removedEntries += 1;
      }
    }
  }
  // Remove redundant TypeScript sources shipped alongside compiled lib/ in DSH UI packages.
  // Keep packages/ and plugins/ intact; only trim node_modules/@deepseek-ai/dsh-client-ui-*.
  const dsDir = path.join(root, '@deepseek-ai');
  if (fs.existsSync(dsDir)) {
    for (const entry of fs.readdirSync(dsDir)) {
      if (!entry.startsWith('dsh-client-ui-') && !entry.startsWith('dsh-experimental-client-ui-')) continue;
      const pkgDir = path.join(dsDir, entry);
      if (!fs.existsSync(path.join(pkgDir, 'lib'))) continue;
      for (const extra of ['src', 'README.md', 'README.zh.md', 'README.i18n.yaml']) {
        const target = path.join(pkgDir, extra);
        if (fs.existsSync(target)) {
          fs.rmSync(target, { recursive: true, force: true });
          removedEntries += 1;
        }
      }
    }
  }
  const removedFiles = pruneFilesRecursive(root);
  return { removedEntries, removedFiles };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targetDir = process.argv[2] ?? 'node_modules';
  const result = pruneHeadlessNodeModules(targetDir);
  console.log(JSON.stringify({ status: 'pruned', targetDir, ...result }));
}
