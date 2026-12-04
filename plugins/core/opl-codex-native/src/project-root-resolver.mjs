import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PROJECT_MARKERS = [
  "AGENTS.md",
  "CLAUDE.md",
  ".opl",
  "opl-package.json",
  ".obsidian",
  "pnpm-workspace.yaml",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod"
];

const TEMPORARY_OR_SYSTEM_PATTERNS = [
  /^\/(?:tmp|private\/tmp|var\/folders|private\/var\/folders)(?:\/|$)/i,
  /^\/(?:Users|home)\/[^/]+\/?$/,
  /^\/(?:Users|home)\/[^/]+\/(?:workspace|workspaces|projects|developer|repos|code|github|src|documents|desktop|downloads)\/?$/i,
  /^\/(?:Users|home)\/[^/]+\/(?:Documents\/)?Codex(?:\/|$)/i,
  /^[a-z]:\/Users\/[^/]+\/(?:Documents\/)?Codex(?:\/|$)/i,
  /^\/mnt\/[a-z]\/Users\/[^/]+\/(?:Documents\/)?Codex(?:\/|$)/i,
  /^\/(?:Users|home)\/[^/]+\/\.(?:opl|opl-studio|dsh|gemini)(?:\/|$)/i,
  /\/(?:Library\/Application Support\/(?:One Person Lab|OPL)|\.opl-app-data)(?:\/|$)/i,
  /\/(?:scratch_workspace[^/]*|scratch-workspaces|codex-temp-[^/]+)(?:\/|$)/i,
  /^\/(?:Users|home)\/[^/]+\/(?:workspace\/)?scratch(?:\/|$)/i
];

const CODEX_DOT_DIR_PATTERN = /^\/(?:Users|home)\/[^/]+\/\.codex(?:\/|$)/i;

const WORKSPACE_CONTAINER_CHILD_PATTERNS = [
  /^(\/(?:Users|home)\/[^/]+\/(?:workspace|workspaces|projects|developer|repos|code|github|src|documents|desktop)\/[^/]+)(?:\/|$)/i,
  /^(\/(?:Users|home)\/[^/]+\/Library\/Mobile Documents\/iCloud~md~obsidian\/Documents\/[^/]+)(?:\/|$)/i
];

const HOME_DIRECT_CHILD_PATTERN = /^(\/(?:Users|home)\/[^/]+)\/([^/]+)(?:\/|$)/;
const NON_PROJECT_HOME_CHILDREN = new Set([
  "library",
  "applications",
  "public",
  "movies",
  "music",
  "pictures",
  "downloads",
  "codex",
  "scratch",
  "scratch_workspace"
]);

let cachedCodexState = { filePath: "", mtimeMs: -1, snapshot: null };
const resolvedCwdCache = new Map();

export function normalizeDirectoryPath(rawPath) {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const slashNormalized = trimmed.replaceAll("\\", "/").replace(/\/{2,}/g, "/");
  if (slashNormalized === "/") return "/";
  return slashNormalized.replace(/\/+$/, "");
}

export function isTemporaryOrSystemCwd(rawPath) {
  const normalized = normalizeDirectoryPath(rawPath);
  if (!normalized || (!normalized.startsWith("/") && !/^[a-z]:\//i.test(normalized))) {
    return true;
  }
  if (TEMPORARY_OR_SYSTEM_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }
  if (CODEX_DOT_DIR_PATTERN.test(normalized) && !/\/\.codex\/worktrees\//i.test(normalized)) {
    return true;
  }
  return false;
}

function isWalkStopBoundary(dir) {
  return dir === "/"
    || /^\/(?:Users|home)\/[^/]+$/.test(dir)
    || /^\/(?:Users|home)\/[^/]+\/(?:workspace|workspaces|projects|developer|repos|code|github|src|documents|desktop|downloads)$/i.test(dir)
    || /^\/(?:Users|home)\/[^/]+\/Library\/Mobile Documents\/iCloud~md~obsidian\/Documents$/i.test(dir)
    || /^\/Volumes\/[^/]+$/.test(dir)
    || /^\/(?:tmp|private|var|opt|srv|etc|usr)$/i.test(dir);
}

function resolveGitRootAt(dir) {
  const gitEntry = path.join(dir, ".git");
  let stat;
  try {
    stat = fs.statSync(gitEntry);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return dir;
  if (!stat.isFile()) return null;
  try {
    const content = fs.readFileSync(gitEntry, "utf8").slice(0, 1024);
    const match = content.match(/^\s*gitdir:\s*(.+?)\s*$/m);
    if (!match) return dir;
    const resolvedGitDir = normalizeDirectoryPath(path.resolve(dir, match[1]));
    const worktreeMatch = resolvedGitDir.match(/^(.*)\/\.git\/worktrees\/[^/]+$/);
    if (worktreeMatch?.[1] && fs.existsSync(worktreeMatch[1])) {
      return normalizeDirectoryPath(worktreeMatch[1]);
    }
    const submoduleMatch = resolvedGitDir.match(/^(.*)\/\.git\/modules\/.+$/);
    if (submoduleMatch?.[1] && fs.existsSync(submoduleMatch[1])) {
      return normalizeDirectoryPath(submoduleMatch[1]);
    }
    return dir;
  } catch {
    return dir;
  }
}

function hasProjectMarkerAt(dir) {
  for (const marker of PROJECT_MARKERS) {
    try {
      if (fs.existsSync(path.join(dir, marker))) return true;
    } catch {
      // Ignore inaccessible entries while walking upward.
    }
  }
  return false;
}

function resolveContainerFallbackRoot(normalizedCwd) {
  for (const pattern of WORKSPACE_CONTAINER_CHILD_PATTERNS) {
    const match = normalizedCwd.match(pattern);
    if (match?.[1] && !isTemporaryOrSystemCwd(match[1])) {
      return match[1];
    }
  }
  const homeChild = normalizedCwd.match(HOME_DIRECT_CHILD_PATTERN);
  if (homeChild) {
    const [, homePrefix, childName] = homeChild;
    if (
      childName
      && !childName.startsWith(".")
      && !NON_PROJECT_HOME_CHILDREN.has(childName.toLowerCase())
    ) {
      const candidate = `${homePrefix}/${childName}`;
      if (!isTemporaryOrSystemCwd(candidate)) return candidate;
    }
  }
  return null;
}

function readCodexGlobalState(env = process.env) {
  const codexHome = env?.CODEX_HOME?.trim() || path.join(env?.HOME?.trim() || os.homedir(), ".codex");
  const filePath = path.join(codexHome, ".codex-global-state.json");
  try {
    const stat = fs.statSync(filePath);
    if (cachedCodexState.filePath === filePath && cachedCodexState.mtimeMs === stat.mtimeMs) {
      return cachedCodexState.snapshot;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const projectlessIds = new Set(
      Array.isArray(parsed?.["projectless-thread-ids"])
        ? parsed["projectless-thread-ids"].filter((id) => typeof id === "string" && id)
        : []
    );
    const savedRoots = new Set();
    for (const key of ["electron-saved-workspace-roots", "active-workspace-roots"]) {
      const list = parsed?.[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const normalized = normalizeDirectoryPath(item);
        if (normalized && !isTemporaryOrSystemCwd(normalized)) savedRoots.add(normalized);
      }
    }
    const localProjects = new Map();
    const rawProjects = parsed?.["local-projects"];
    if (rawProjects && typeof rawProjects === "object" && !Array.isArray(rawProjects)) {
      for (const [id, value] of Object.entries(rawProjects)) {
        if (!value || typeof value !== "object") continue;
        const roots = Array.isArray(value.rootPaths)
          ? value.rootPaths.map(normalizeDirectoryPath).filter((root) => root && !isTemporaryOrSystemCwd(root))
          : [];
        if (roots.length > 0) {
          localProjects.set(id, {
            id,
            name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : path.basename(roots[0]),
            roots
          });
        }
      }
    }
    const threadAssignments = new Map();
    const rawAssignments = parsed?.["thread-project-assignments"];
    if (rawAssignments && typeof rawAssignments === "object" && !Array.isArray(rawAssignments)) {
      for (const [threadId, assignment] of Object.entries(rawAssignments)) {
        const projectId = typeof assignment === "string" ? assignment : assignment?.projectId;
        if (typeof projectId === "string" && localProjects.has(projectId)) {
          threadAssignments.set(threadId, localProjects.get(projectId));
        }
      }
    }
    const snapshot = { projectlessIds, savedRoots, localProjects, threadAssignments };
    cachedCodexState = { filePath, mtimeMs: stat.mtimeMs, snapshot };
    return snapshot;
  } catch {
    return null;
  }
}

function resolveFilesystemRootCached(normalizedCwd, savedRoots) {
  const cacheKey = `${normalizedCwd}::${savedRoots ? [...savedRoots].sort().join("|") : ""}`;
  if (resolvedCwdCache.has(cacheKey)) return resolvedCwdCache.get(cacheKey);
  if (resolvedCwdCache.size > 1024) resolvedCwdCache.clear();

  let existsOnDisk = false;
  try {
    existsOnDisk = fs.existsSync(normalizedCwd);
  } catch {
    existsOnDisk = false;
  }

  let outermostSavedRoot = null;
  if (savedRoots) {
    for (const root of savedRoots) {
      if (normalizedCwd === root || normalizedCwd.startsWith(`${root}/`)) {
        if (!outermostSavedRoot || root.length < outermostSavedRoot.length) {
          outermostSavedRoot = root;
        }
      }
    }
  }

  if (!existsOnDisk) {
    const fallback = outermostSavedRoot ?? resolveContainerFallbackRoot(normalizedCwd);
    const result = { existsOnDisk: false, projectRoot: fallback };
    resolvedCwdCache.set(cacheKey, result);
    return result;
  }

  let outermostGitRoot = null;
  let outermostMarkerRoot = null;
  let cursor = normalizedCwd;
  let depth = 0;
  while (cursor && !isWalkStopBoundary(cursor) && depth < 32) {
    const gitRoot = resolveGitRootAt(cursor);
    if (gitRoot && !isTemporaryOrSystemCwd(gitRoot)) {
      outermostGitRoot = gitRoot;
    }
    if (hasProjectMarkerAt(cursor) && !isTemporaryOrSystemCwd(cursor)) {
      outermostMarkerRoot = cursor;
    }
    const parent = normalizeDirectoryPath(path.dirname(cursor));
    if (!parent || parent === cursor) break;
    cursor = parent;
    depth += 1;
  }

  // If cwd was inside ~/.codex/worktrees/... and did NOT resolve to an external Git repo,
  // treat it as a temporary Codex worktree rather than a real user project.
  if (CODEX_DOT_DIR_PATTERN.test(normalizedCwd)) {
    const externalGit = outermostGitRoot && !CODEX_DOT_DIR_PATTERN.test(outermostGitRoot) ? outermostGitRoot : null;
    const result = { existsOnDisk: true, projectRoot: externalGit, temporaryWorktree: !externalGit };
    resolvedCwdCache.set(cacheKey, result);
    return result;
  }

  const projectRoot = outermostGitRoot
    ?? outermostSavedRoot
    ?? outermostMarkerRoot
    ?? resolveContainerFallbackRoot(normalizedCwd)
    ?? normalizedCwd;

  const result = { existsOnDisk: true, projectRoot, temporaryWorktree: false };
  resolvedCwdCache.set(cacheKey, result);
  return result;
}

export function resolveThreadProjectMetadata(thread, options = {}) {
  const extra = thread?.extra && typeof thread.extra === "object" ? thread.extra : {};
  const explicitCanonicalProjectId = [
    thread?.canonicalProjectId,
    thread?.canonical_project_id,
    extra.canonicalProjectId,
    extra.canonical_project_id,
    thread?.projectId
  ].find((value) => typeof value === "string" && value.trim());
  const explicitTemporary = [
    thread?.isTemporaryWorkspace,
    thread?.is_temporary_workspace,
    extra.isTemporaryWorkspace,
    extra.is_temporary_workspace
  ].some((value) => value === true);

  if (typeof explicitCanonicalProjectId === "string" && explicitCanonicalProjectId.trim()) {
    const normalizedExplicit = normalizeDirectoryPath(explicitCanonicalProjectId);
    return {
      canonicalProjectId: normalizedExplicit,
      projectLabel: typeof thread?.projectLabel === "string" && thread.projectLabel.trim()
        ? thread.projectLabel.trim()
        : path.basename(normalizedExplicit),
      isTemporaryWorkspace: explicitTemporary || isTemporaryOrSystemCwd(thread?.cwd ?? "")
    };
  }

  const normalizedCwd = normalizeDirectoryPath(thread?.cwd ?? "");
  const codexState = options.readGlobalState === false ? null : readCodexGlobalState(options.env);
  const threadId = typeof thread?.id === "string" ? thread.id.trim() : "";

  if (threadId && codexState?.projectlessIds.has(threadId)) {
    return {
      canonicalProjectId: undefined,
      projectLabel: undefined,
      isTemporaryWorkspace: true
    };
  }

  if (threadId && codexState?.threadAssignments.has(threadId)) {
    const assigned = codexState.threadAssignments.get(threadId);
    const matchedRoot = assigned.roots.find((root) => normalizedCwd === root || normalizedCwd.startsWith(`${root}/`))
      ?? assigned.roots[0];
    if (matchedRoot) {
      return {
        canonicalProjectId: matchedRoot,
        projectLabel: assigned.roots.length === 1 ? assigned.name : path.basename(matchedRoot),
        isTemporaryWorkspace: explicitTemporary || isTemporaryOrSystemCwd(normalizedCwd)
      };
    }
  }

  if (explicitTemporary || isTemporaryOrSystemCwd(normalizedCwd)) {
    return {
      canonicalProjectId: undefined,
      projectLabel: undefined,
      isTemporaryWorkspace: true
    };
  }

  const resolved = resolveFilesystemRootCached(normalizedCwd, codexState?.savedRoots);
  if (resolved.temporaryWorktree) {
    return {
      canonicalProjectId: undefined,
      projectLabel: undefined,
      isTemporaryWorkspace: true
    };
  }

  // Only stamp canonicalProjectId when disk resolution succeeded or rolled up a
  // deeper subdirectory to its parent project root; synthetic test fixtures that
  // do not exist on disk and are already root-level keep canonicalProjectId undefined.
  if (resolved.projectRoot && (resolved.existsOnDisk || resolved.projectRoot !== normalizedCwd)) {
    return {
      canonicalProjectId: resolved.projectRoot,
      projectLabel: path.basename(resolved.projectRoot),
      isTemporaryWorkspace: false
    };
  }

  return {
    canonicalProjectId: undefined,
    projectLabel: undefined,
    isTemporaryWorkspace: false
  };
}

export function ensureManagedUnboundWorkspace(stateDir, env = process.env) {
  const baseRoot = typeof stateDir === "string" && stateDir.trim()
    ? stateDir.trim()
    : env?.OPL_STUDIO_DATA_ROOT?.trim()
      || env?.OPL_DATA_DIR?.trim()
      || path.join(env?.HOME?.trim() || os.homedir(), ".opl-studio");
  const scratchDir = path.resolve(baseRoot, "conversations", "codex-temp-unbound");
  try {
    fs.mkdirSync(scratchDir, { recursive: true });
  } catch {
    // Fall back to os.tmpdir if stateDir is read-only in restricted environments.
    const tmpFallback = path.resolve(os.tmpdir(), "opl-studio-scratch", "codex-temp-unbound");
    try { fs.mkdirSync(tmpFallback, { recursive: true }); } catch {}
    return tmpFallback;
  }
  return scratchDir;
}
