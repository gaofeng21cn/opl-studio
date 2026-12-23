import { pathToFileURL } from "node:url";

const mirrorUrl = "https://dl.medopl.com/runtime-deps/manifest.json";
const caskUrl = "https://formulae.brew.sh/api/cask/antigravity-cli.json";

export function validateAgyBuildInput({ version = "", url, sha256 }, { frozen = false } = {}) {
  const normalizedSha = String(sha256 ?? "").replace(/^sha256:/i, "");
  if ((!frozen || url) && !/^https:\/\/\S+$/.test(url ?? "") || !/^[a-f0-9]{64}$/i.test(normalizedSha)
    || (version && !/^\d+\.\d+\.\d+$/.test(version))) {
    throw new Error("AGY requires an HTTPS archive URL, a platform SHA-256, and an optional numeric version.");
  }
  return { version, url, sha256: normalizedSha.toLowerCase() };
}

export async function resolveAgyBuildInput(architecture, fetchImpl = fetch) {
  const caskPlatform = { x64: "x86_64_linux", arm64: "arm64_linux" }[architecture];
  if (!caskPlatform) throw new Error(`Unsupported AGY architecture: ${architecture}`);
  const fetchJson = async (url) => {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`AGY metadata request returned HTTP ${response.status}`);
    return response.json();
  };
  const tryMirror = async () => {
    const { agy_cli: release } = await fetchJson(mirrorUrl);
    const artifact = release?.platforms?.[`linux-${architecture}`];
    return validateAgyBuildInput({
      version: release?.version,
      url: artifact?.url && new URL(artifact.url, mirrorUrl).href,
      sha256: artifact?.sha256
    });
  };
  const tryCask = async () => {
    const cask = await fetchJson(caskUrl);
    return validateAgyBuildInput({ ...cask.variations?.[caskPlatform], version: cask.version?.split(",")[0] });
  };
  const preferCask = fetchImpl === fetch && !process.env.OPL_MIRROR_BASE_URL && process.env.GITHUB_ACTIONS === "true";
  const ordered = preferCask ? [["cask", tryCask], ["mirror", tryMirror]] : [["mirror", tryMirror], ["cask", tryCask]];
  const errors = [];
  for (const [label, loader] of ordered) {
    try {
      return await loader();
    } catch (error) {
      errors.push(`${label}: ${error.message}`);
    }
  }
  throw new Error(`Cannot resolve a verified AGY archive for linux-${architecture}: ${errors.join("; ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = await resolveAgyBuildInput(process.argv[2]);
  console.log(process.argv[3] === "--shell" ? [input.url, input.sha256, input.version].join(" ") : JSON.stringify(input));
  // Exit promptly so Node 24 undici keep-alive sockets cannot stall execFileSync callers.
  process.exit(0);
}
